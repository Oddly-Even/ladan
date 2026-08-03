/**
 * ID-JAG assertion validator for the token endpoint.
 *
 * Validates an Identity Assertion JWT Authorization Grant
 * (draft-ietf-oauth-identity-assertion-authz-grant, MCP SEP-990) issued by
 * the enterprise IdP: `typ` header, signature against the IdP's JWKS,
 * `iss`/`aud`/`exp`, required claims, client binding, and single-use `jti`.
 * Modeled on the resource-server verifier (`src/lib/auth/oauth/verify.ts`):
 * typed errors, structured warn logs on every rejection path.
 */
import { decodeProtectedHeader, errors as joseErrors, jwtVerify, type JWTPayload } from "jose";

import { asIssuer } from "@/lib/auth/as/issuer";
import { claimJti } from "@/lib/auth/as/replay";
import { IdJagValidationError } from "@/lib/auth/as/types";
import { getJwks } from "@/lib/auth/oauth/discovery";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";

/**
 * The required JWS `typ` for an ID-JAG. The explicit check is the
 * security-critical line of this module: without it an ordinary IdP-issued
 * ID token or access token (`typ: "JWT"` / `"at+jwt"`) could be replayed as
 * an authorization grant.
 */
const ID_JAG_TYP = "oauth-id-jag+jwt";

/** Same signature-algorithm whitelist as the resource-server verifier. */
const ALLOWED_ALGORITHMS = ["RS256", "ES256", "PS256", "EdDSA"] as const;

export type ValidatedIdJag = {
  /** End-user subject at the enterprise IdP. */
  sub: string;
  /** Requesting app's client id at the IdP (byte-matched against the POSTed param). */
  clientId: string;
  /** Target resource identifier — resolved to an MCP server by the route. */
  resource: string;
  /**
   * Scopes granted by the assertion's `scope` claim, or null when the
   * assertion carries none (the caller then falls back to the slug's
   * effective scopes).
   */
  scopes: string[] | null;
  /** Full verified payload, for identity passthrough at mint time. */
  payload: JWTPayload;
};

/** The IdP issuer trusted for ID-JAG assertions, or null when unconfigured. */
export function idJagTrustedIssuer(): string | null {
  const config = loadConfig();
  return config.IDJAG_TRUSTED_ISSUER ?? config.OAUTH_ISSUER ?? null;
}

export async function validateIdJag(input: {
  assertion: string;
  /** `client_id` form param from the token request. */
  clientId: string;
}): Promise<ValidatedIdJag> {
  const config = loadConfig();
  const trustedIssuer = idJagTrustedIssuer();
  if (!trustedIssuer) {
    // The route 404s before reaching here; this guards direct callers.
    throw new IdJagValidationError("invalid_request", "no trusted ID-JAG issuer configured");
  }

  // 1. `typ` gate, before any signature work. `jwtVerify`'s `typ` option
  //    would also enforce this, but the explicit pre-check gives the
  //    conformance-critical rejection its own error message and log line.
  let typ: string | undefined;
  try {
    typ = decodeProtectedHeader(input.assertion).typ;
  } catch (err) {
    throw new IdJagValidationError("invalid_grant", "assertion is not a well-formed JWT", {
      cause: err,
    });
  }
  if (typ !== ID_JAG_TYP) {
    logger.warn({ typ: typ ?? null }, "as: assertion rejected — wrong typ header");
    throw new IdJagValidationError(
      "invalid_grant",
      `assertion \`typ\` must be "${ID_JAG_TYP}" (got ${typ ? `"${typ}"` : "none"})`,
    );
  }

  // 2. Signature + iss/aud/exp against the enterprise IdP's JWKS. The
  //    audience of an ID-JAG is Ladan's AS issuer identifier — NOT the MCP
  //    resource (that's the `resource` claim).
  const jwks = await getJwks(trustedIssuer, config.IDJAG_JWKS_URI ?? null);
  let payload: JWTPayload;
  try {
    const verified = await jwtVerify(input.assertion, jwks, {
      issuer: trustedIssuer,
      audience: asIssuer(),
      typ: ID_JAG_TYP,
      algorithms: [...ALLOWED_ALGORITHMS],
      clockTolerance: config.OAUTH_CLOCK_TOLERANCE_SECONDS,
    });
    payload = verified.payload;
  } catch (err) {
    logger.warn(
      {
        issuer: trustedIssuer,
        joseClass: err instanceof Error ? err.constructor.name : typeof err,
        joseMessage: err instanceof Error ? err.message : String(err),
      },
      "as: assertion verification failed",
    );
    throw new IdJagValidationError(
      "invalid_grant",
      err instanceof joseErrors.JWTExpired ? "assertion has expired" : "assertion is invalid",
      { cause: err },
    );
  }

  // 3. Required claims.
  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    throw new IdJagValidationError("invalid_grant", "assertion missing `sub` claim");
  }
  if (typeof payload.iat !== "number") {
    throw new IdJagValidationError("invalid_grant", "assertion missing `iat` claim");
  }
  const assertedClientId = (payload as { client_id?: unknown }).client_id;
  if (typeof assertedClientId !== "string" || assertedClientId.length === 0) {
    throw new IdJagValidationError("invalid_grant", "assertion missing `client_id` claim");
  }
  if (assertedClientId !== input.clientId) {
    logger.warn(
      { asserted: assertedClientId, posted: input.clientId },
      "as: client_id mismatch between assertion and token request",
    );
    throw new IdJagValidationError(
      "invalid_client",
      "`client_id` does not match the assertion's `client_id` claim",
    );
  }
  if (
    config.IDJAG_ALLOWED_CLIENT_IDS.length > 0 &&
    !config.IDJAG_ALLOWED_CLIENT_IDS.includes(assertedClientId)
  ) {
    logger.warn({ clientId: assertedClientId }, "as: client_id not in IDJAG_ALLOWED_CLIENT_IDS");
    throw new IdJagValidationError("unauthorized_client", "client is not allowed on this AS");
  }
  const resource = (payload as { resource?: unknown }).resource;
  if (typeof resource !== "string" || resource.length === 0) {
    throw new IdJagValidationError("invalid_grant", "assertion missing `resource` claim");
  }
  const jti = payload.jti;
  if (typeof jti !== "string" || jti.length === 0) {
    throw new IdJagValidationError("invalid_grant", "assertion missing `jti` claim");
  }

  // 4. Single-use jti. TTL = the assertion's remaining lifetime + skew; after
  //    that, step 2's `exp` check rejects the assertion on its own.
  const exp = typeof payload.exp === "number" ? payload.exp : 0;
  const ttlSeconds = Math.ceil(exp - Date.now() / 1000 + config.OAUTH_CLOCK_TOLERANCE_SECONDS + 1);
  const fresh = await claimJti(trustedIssuer, jti, ttlSeconds);
  if (!fresh) {
    logger.warn({ sub: payload.sub, jti }, "as: assertion replay rejected");
    throw new IdJagValidationError("invalid_grant", "assertion has already been redeemed");
  }

  return {
    sub: payload.sub,
    clientId: assertedClientId,
    resource,
    scopes: extractScopeClaim(payload),
    payload,
  };
}

/**
 * `scope` from the assertion: RFC 6749 space-delimited string (arrays
 * accepted for IdP tolerance, matching the resource-server verifier).
 * Null when absent — semantically "the IdP expressed no downscoping".
 */
function extractScopeClaim(payload: JWTPayload): string[] | null {
  const raw = (payload as { scope?: unknown }).scope;
  if (raw == null) return null;
  if (typeof raw === "string") {
    return raw
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  if (Array.isArray(raw)) {
    return raw.filter((s): s is string => typeof s === "string" && s.length > 0);
  }
  return null;
}
