/**
 * Bundle trust — distro-keyring style.
 *
 * A bundle is signed with Ed25519 over the manifest digest. The Oddly Even root
 * key is PINNED IN CODE, the way a distribution ships its keyring in the base
 * image: a trust root that arrives over the same channel as the artifact it
 * signs is not a trust root. Additional publishers are added deliberately, by
 * confirming a key fingerprint (`bundle_publisher`).
 *
 * Signature verification ships even though bundle #1 is free and public. It is
 * the trust model, not the paywall: a free bundle rewrites what a municipality's
 * assistant answers, so "who published this" matters regardless of price.
 *
 * Air-gapped file import of an unverified bundle IS allowed — a signed artifact
 * that cannot reach a keyring is a real situation — but only behind an explicit,
 * audited acknowledgment, and the bundle is marked `unverified_acknowledged`
 * forever after.
 */
import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";

import type { BundleManifest } from "./manifest";
import { manifestDigest } from "./manifest";

/**
 * The Oddly Even root signing key, raw Ed25519 public key, base64. Pinned here
 * on purpose — see the module note. Rotating it is a release, not a setting.
 *
 * !! PLACEHOLDER !! This is a discarded keypair's public half: the private key
 * was never kept, so nothing can be signed under it. It is a valid curve point
 * so the verifier behaves normally (every real bundle reads `unknown_publisher`
 * until it is replaced). Before publishing the first bundle, generate the real
 * root keypair, keep the private half in the release secret store, and replace
 * the value below. See docs/bundles.md, "Trust".
 */
export const ODDLY_EVEN_ROOT_KEY_B64 = "JHHlzA7NgZlgo+K84Sx3GqHIPinVcAb4ne+MhJO9bWI=";

export type TrustedPublisher = {
  name: string;
  /** Raw Ed25519 public key, base64. */
  publicKey: string;
  fingerprint: string;
  /** Pinned in code (the root) vs. confirmed by an operator. */
  origin: "builtin" | "confirmed";
};

/** sha256 (hex) of the raw public key bytes — the value operators confirm. */
export function keyFingerprint(publicKeyB64: string): string {
  return createHash("sha256").update(Buffer.from(publicKeyB64, "base64")).digest("hex");
}

/** The publisher pinned in this build. */
export function builtinPublisher(): TrustedPublisher {
  return {
    name: "Oddly Even AB",
    publicKey: ODDLY_EVEN_ROOT_KEY_B64,
    fingerprint: keyFingerprint(ODDLY_EVEN_ROOT_KEY_B64),
    origin: "builtin",
  };
}

/** Wrap a raw 32-byte Ed25519 public key in the SPKI DER the verifier expects. */
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function toKeyObject(publicKeyB64: string) {
  const raw = Buffer.from(publicKeyB64, "base64");
  if (raw.length !== 32) {
    throw new Error(`Ed25519 public key must be 32 raw bytes (got ${raw.length})`);
  }
  return createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    format: "der",
    type: "spki",
  });
}

export type VerifyOutcome =
  | { ok: true; publisher: TrustedPublisher }
  | {
      ok: false;
      reason: "missing_signature" | "unknown_publisher" | "bad_signature";
      detail: string;
    };

/**
 * Verify a manifest's detached signature against the trust store.
 *
 * The manifest names its publisher by key fingerprint; the signature must
 * verify under exactly that key, and that key must be trusted. Naming an
 * untrusted key is `unknown_publisher` (the operator can confirm it); naming a
 * trusted key with a signature that does not verify is `bad_signature`, which is
 * tampering and is never confirmable away.
 */
export function verifyManifestSignature(
  manifest: BundleManifest,
  signature: Uint8Array | null,
  trusted: readonly TrustedPublisher[],
): VerifyOutcome {
  if (!signature || signature.length === 0) {
    return { ok: false, reason: "missing_signature", detail: "bundle.sig is absent or empty" };
  }
  const publisher = trusted.find((p) => p.fingerprint === manifest.publisher.keyFingerprint);
  if (!publisher) {
    return {
      ok: false,
      reason: "unknown_publisher",
      detail: `no trusted key with fingerprint ${manifest.publisher.keyFingerprint}`,
    };
  }
  let valid = false;
  try {
    valid = verifySignature(
      null,
      manifestDigest(manifest),
      toKeyObject(publisher.publicKey),
      signature,
    );
  } catch (err) {
    return {
      ok: false,
      reason: "bad_signature",
      detail: err instanceof Error ? err.message : "signature verification failed",
    };
  }
  return valid
    ? { ok: true, publisher }
    : {
        ok: false,
        reason: "bad_signature",
        detail: "the signature does not match the manifest digest",
      };
}
