/**
 * OIDC discovery + JWKS caching for the OAuth resource-server verifier.
 *
 * Per-issuer cache of `{ discoveryDoc, jwks }` where `jwks` is the
 * `jose.createRemoteJWKSet` instance. jose handles its own per-key
 * cooldown internally; what we cache here is the discovery doc lookup
 * (one HTTP fetch + JSON parse per issuer per TTL), plus the JWKS object
 * itself so we don't reconstruct it on every request.
 *
 * `OAUTH_JWKS_URI` short-circuits discovery and is the load-bearing
 * escape hatch when the canonical issuer URL (the one in the JWT's `iss`
 * claim) isn't reachable from inside the server's network. The typical
 * trigger is containerized dev where the IdP has separate frontchannel +
 * backchannel hostnames — set `OAUTH_JWKS_URI` to the backchannel JWKS
 * URL while keeping `OAUTH_ISSUER` on the canonical one. Also covers
 * air-gapped deployments and non-OIDC OAuth servers that don't expose
 * `/.well-known/openid-configuration` at all. See docs/oauth.md.
 */
import { createLocalJWKSet, createRemoteJWKSet, type JWTVerifyGetKey } from "jose";
import { asIssuer } from "@/lib/auth/as/issuer";
import { localJwksDocument } from "@/lib/auth/as/keys";
import { logger } from "@/lib/logger";
import { OAuthVerificationError } from "./types";

type CacheEntry = {
  jwksUri: string;
  jwks: JWTVerifyGetKey;
  expiresAt: number;
};

const DISCOVERY_TTL_MS = 10 * 60 * 1000; // 10 minutes
const cache = new Map<string, CacheEntry>();

/**
 * Build (or fetch from cache) the JWKS resolver for the given issuer.
 * `jwksUriOverride` short-circuits discovery — use it when the IdP
 * doesn't expose a discovery doc.
 */
export async function getJwks(
  issuer: string,
  jwksUriOverride: string | null,
): Promise<JWTVerifyGetKey> {
  const now = Date.now();
  const cached = cache.get(issuer);
  if (cached && cached.expiresAt > now) {
    logger.debug(
      { issuer, jwksUri: cached.jwksUri, cacheRemainingMs: cached.expiresAt - now },
      "oauth: jwks cache hit",
    );
    return cached.jwks;
  }

  // Local-issuer short-circuit: tokens minted by Ladan's own embedded AS
  // (enterprise_oauth mode) verify against the `as_signing_key` table
  // directly — no HTTP self-call, which would deadlock a single-worker dev
  // server. Same cache + TTL as remote issuers, so key rotation propagates
  // within DISCOVERY_TTL_MS (and `_resetDiscoveryCache` covers tests).
  if (issuer === asIssuer()) {
    const jwks = createLocalJWKSet(
      (await localJwksDocument()) as Parameters<typeof createLocalJWKSet>[0],
    );
    cache.set(issuer, { jwksUri: "local:as_signing_key", jwks, expiresAt: now + DISCOVERY_TTL_MS });
    return jwks;
  }

  const jwksUri = jwksUriOverride ?? (await discoverJwksUri(issuer));
  logger.info(
    { issuer, jwksUri, source: jwksUriOverride ? "OAUTH_JWKS_URI override" : "OIDC discovery" },
    "oauth: jwks resolved",
  );
  const jwks = createRemoteJWKSet(new URL(jwksUri), {
    cooldownDuration: 30_000,
    cacheMaxAge: 10 * 60 * 1000,
  });
  cache.set(issuer, { jwksUri, jwks, expiresAt: now + DISCOVERY_TTL_MS });
  return jwks;
}

async function discoverJwksUri(issuer: string): Promise<string> {
  // Per OIDC discovery / RFC 8414, the doc lives at
  // `${issuer}/.well-known/openid-configuration`. Some RFC 8414 servers
  // also expose `${issuer}/.well-known/oauth-authorization-server`; we
  // try OIDC first since most IdPs ship it.
  const url = `${trimTrailingSlash(issuer)}/.well-known/openid-configuration`;
  logger.debug({ issuer, url }, "oauth: fetching OIDC discovery doc");
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { accept: "application/json" },
      // The discovery doc is a static config — short timeout is fine.
      signal: AbortSignal.timeout(5_000),
    });
  } catch (err) {
    logger.warn({ issuer, err }, "oauth discovery network error");
    throw new OAuthVerificationError(
      "discovery_failed",
      `OIDC discovery failed for issuer ${issuer}`,
      { cause: err },
    );
  }
  if (!res.ok) {
    throw new OAuthVerificationError(
      "discovery_failed",
      `OIDC discovery returned ${res.status} for issuer ${issuer}`,
    );
  }
  let doc: unknown;
  try {
    doc = await res.json();
  } catch (err) {
    throw new OAuthVerificationError(
      "discovery_failed",
      `OIDC discovery doc was not JSON for issuer ${issuer}`,
      { cause: err },
    );
  }
  if (!doc || typeof doc !== "object" || !("jwks_uri" in doc)) {
    throw new OAuthVerificationError(
      "discovery_failed",
      `OIDC discovery doc missing jwks_uri for issuer ${issuer}`,
    );
  }
  const jwksUri = (doc as { jwks_uri: unknown }).jwks_uri;
  if (typeof jwksUri !== "string" || jwksUri.length === 0) {
    throw new OAuthVerificationError(
      "discovery_failed",
      `OIDC discovery doc had non-string jwks_uri for issuer ${issuer}`,
    );
  }
  return jwksUri;
}

function trimTrailingSlash(s: string): string {
  return s.endsWith("/") ? s.slice(0, -1) : s;
}

/** Test seam — clears the cache so a test's fresh mock IdP isn't shadowed. */
export function _resetDiscoveryCache(): void {
  cache.clear();
}
