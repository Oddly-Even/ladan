/**
 * Signing-key management for the embedded authorization server.
 *
 * Exactly one `active` row in `as_signing_key` signs new access tokens
 * (enforced by a partial unique index). The private key is stored as a PKCS8
 * PEM wrapped with `encryptString`; the public half is a plain JWK so the
 * JWKS route (`/api/oauth/jwks`) never touches private material. Retired keys
 * stay in the published JWKS until pruned by `scripts/rotate-as-key.ts`, so
 * tokens signed just before a rotation keep verifying until they expire.
 */
import { randomBytes } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import { exportJWK, exportPKCS8, generateKeyPair, importPKCS8 } from "jose";

import { loadConfig } from "@/lib/config";
import { decryptString, encryptString } from "@/lib/crypto/encryption";
import { db } from "@/lib/db/client";
import { asSigningKey } from "@/lib/db/schema";
import { logger } from "@/lib/logger";

/** Only algorithm the embedded AS signs with. */
export const AS_SIGNING_ALG = "ES256";

export type ActiveSigningKey = {
  kid: string;
  alg: typeof AS_SIGNING_ALG;
  privateKey: CryptoKey;
};

/**
 * Idempotently guarantee an active signing key exists. Called best-effort at
 * boot (src/instrumentation.ts) and lazily by `getActiveSigningKey`. Races
 * between replicas are settled by the partial unique index: the loser's
 * insert no-ops and both re-read the winner's row.
 */
export async function ensureActiveSigningKey(): Promise<void> {
  const existing = await db
    .select({ kid: asSigningKey.kid })
    .from(asSigningKey)
    .where(eq(asSigningKey.status, "active"))
    .limit(1);
  if (existing.length > 0) return;

  const { publicKey, privateKey } = await generateKeyPair(AS_SIGNING_ALG, { extractable: true });
  const kid = `es256-${randomBytes(8).toString("hex")}`;
  const publicJwk = { ...(await exportJWK(publicKey)), kid, alg: AS_SIGNING_ALG, use: "sig" };
  const pkcs8 = await exportPKCS8(privateKey);

  await db
    .insert(asSigningKey)
    .values({
      kid,
      alg: AS_SIGNING_ALG,
      privateKeyEnc: encryptString(pkcs8),
      publicJwk,
      status: "active",
    })
    .onConflictDoNothing();
  logger.info({ kid }, "as: signing key generated");
}

/**
 * Boot-time wrapper: generate a key only on deployments that can actually use
 * the embedded AS — enterprise_oauth-mode servers exist, or an ID-JAG issuer
 * is configured. Keeps deployments that never touch enterprise auth from
 * carrying key material.
 */
export async function ensureSigningKeyIfConfigured(): Promise<void> {
  const config = loadConfig();
  if (!config.IDJAG_TRUSTED_ISSUER && !config.OAUTH_ISSUER) return;
  await ensureActiveSigningKey();
}

const KEY_CACHE_TTL_MS = 60_000;
let cachedActive: { key: ActiveSigningKey; expiresAt: number } | null = null;

/**
 * The active key with its private half imported, for `SignJWT`. Cached ~60s
 * (same philosophy as the api-key auth cache): rotation flips the DB row and
 * the old key keeps signing for at most the TTL, which is harmless — the
 * retired key stays published in the JWKS anyway.
 */
export async function getActiveSigningKey(): Promise<ActiveSigningKey> {
  const now = Date.now();
  if (cachedActive && cachedActive.expiresAt > now) return cachedActive.key;

  let [row] = await db
    .select({
      kid: asSigningKey.kid,
      privateKeyEnc: asSigningKey.privateKeyEnc,
    })
    .from(asSigningKey)
    .where(eq(asSigningKey.status, "active"))
    .limit(1);
  if (!row) {
    await ensureActiveSigningKey();
    [row] = await db
      .select({
        kid: asSigningKey.kid,
        privateKeyEnc: asSigningKey.privateKeyEnc,
      })
      .from(asSigningKey)
      .where(eq(asSigningKey.status, "active"))
      .limit(1);
  }
  if (!row) throw new Error("as: no active signing key and generation failed");

  const privateKey = await importPKCS8(decryptString(row.privateKeyEnc), AS_SIGNING_ALG);
  const key: ActiveSigningKey = { kid: row.kid, alg: AS_SIGNING_ALG, privateKey };
  cachedActive = { key, expiresAt: now + KEY_CACHE_TTL_MS };
  return key;
}

/**
 * The local JWKS document (`/api/oauth/jwks`): public JWKs of every stored
 * key, active and retired alike. Retired rows are removed by the rotation
 * script once every token they could have signed has expired.
 */
export async function localJwksDocument(): Promise<{ keys: Record<string, unknown>[] }> {
  const rows = await db
    .select({ publicJwk: asSigningKey.publicJwk })
    .from(asSigningKey)
    .orderBy(asSigningKey.createdAt);
  return { keys: rows.map((r) => r.publicJwk) };
}

/**
 * Rotate: retire the current active key (it stays in the JWKS so in-flight
 * tokens keep verifying) and insert a fresh active one. Runbook operation —
 * `bun run as:rotate-key` (scripts/rotate-as-key.ts); no cron.
 */
export async function rotateSigningKey(): Promise<{ newKid: string; retiredKid: string | null }> {
  const { publicKey, privateKey } = await generateKeyPair(AS_SIGNING_ALG, { extractable: true });
  const kid = `es256-${randomBytes(8).toString("hex")}`;
  const publicJwk = { ...(await exportJWK(publicKey)), kid, alg: AS_SIGNING_ALG, use: "sig" };
  const pkcs8 = await exportPKCS8(privateKey);

  const retiredKid = await db.transaction(async (tx) => {
    const retired = await tx
      .update(asSigningKey)
      .set({ status: "retired", retiredAt: new Date() })
      .where(eq(asSigningKey.status, "active"))
      .returning({ kid: asSigningKey.kid });
    await tx.insert(asSigningKey).values({
      kid,
      alg: AS_SIGNING_ALG,
      privateKeyEnc: encryptString(pkcs8),
      publicJwk,
      status: "active",
    });
    return retired[0]?.kid ?? null;
  });
  _resetSigningKeyCache();
  logger.info({ newKid: kid, retiredKid }, "as: signing key rotated");
  return { newKid: kid, retiredKid };
}

/**
 * Remove retired keys whose signed tokens have all long expired, shrinking
 * the published JWKS. 24h is comfortably beyond the maximum access-token TTL
 * (AS_ACCESS_TOKEN_TTL_SECONDS caps at 1h) plus any clock skew.
 */
export async function pruneRetiredKeys(): Promise<string[]> {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const pruned = await db
    .delete(asSigningKey)
    .where(and(eq(asSigningKey.status, "retired"), lt(asSigningKey.retiredAt, cutoff)))
    .returning({ kid: asSigningKey.kid });
  return pruned.map((r) => r.kid);
}

/** Test seam — drop the cached private key so rotation is visible immediately. */
export function _resetSigningKeyCache(): void {
  cachedActive = null;
}
