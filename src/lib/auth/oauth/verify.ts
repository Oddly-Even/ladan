/**
 * Generic OAuth 2.1 JWT verifier — issuer-agnostic. Verifies signature,
 * issuer, audience, expiry, then enforces the resolved per-server scope
 * requirements. Throws a typed `OAuthVerificationError` whose `code` the
 * route handler maps to 401 / 403 + the right `WWW-Authenticate` header.
 *
 * The verifier is a pure function: callers are responsible for resolving
 * the effective required scopes (see `./resolve-scopes.ts`) and passing
 * them in. This keeps inheritance logic out of the cryptographic path.
 */
import { errors as joseErrors, jwtVerify, type JWTPayload } from "jose";
import { getJwks } from "./discovery";
import { OAuthVerificationError, type CallerIdentity, type DeploymentOAuthConfig } from "./types";

const ALLOWED_ALGORITHMS = ["RS256", "ES256", "PS256", "EdDSA"] as const;

export type VerifyJwtInput = {
  /** Bearer token (no "Bearer " prefix). */
  token: string;
  /** Expected audience for this resource — typically `${PUBLIC_BASE_URL}/mcp/${slug}`. */
  audience: string;
  /** Scope claims the token must carry. Empty array = no scope gate. */
  effectiveRequiredScopes: string[];
  /** Deployment-wide OAuth config (issuer + jwks override). */
  config: DeploymentOAuthConfig;
};

export async function verifyJwt(input: VerifyJwtInput): Promise<CallerIdentity> {
  const { token, audience, effectiveRequiredScopes, config } = input;

  const jwks = await getJwks(config.issuer, config.jwksUri);

  let payload: JWTPayload;
  try {
    const verified = await jwtVerify(token, jwks, {
      issuer: config.issuer,
      audience,
      algorithms: [...ALLOWED_ALGORITHMS],
    });
    payload = verified.payload;
  } catch (err) {
    throw mapJoseError(err);
  }

  const scopes = extractScopes(payload);
  if (effectiveRequiredScopes.length > 0) {
    const missing = effectiveRequiredScopes.filter((s) => !scopes.includes(s));
    if (missing.length > 0) {
      throw new OAuthVerificationError(
        "insufficient_scope",
        `token missing required scope(s): ${missing.join(", ")}`,
        { missingScopes: missing },
      );
    }
  }

  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    throw new OAuthVerificationError("invalid_token", "token missing `sub` claim");
  }
  if (typeof payload.iss !== "string" || payload.iss.length === 0) {
    throw new OAuthVerificationError("invalid_token", "token missing `iss` claim");
  }

  return {
    sub: payload.sub,
    email: stringClaim(payload, "email"),
    name: stringClaim(payload, "name"),
    preferredUsername: stringClaim(payload, "preferred_username"),
    issuer: payload.iss,
    scopes,
    raw: payload,
  };
}

/**
 * Parse the `scope` claim. RFC 6749 specifies a space-delimited string,
 * but some IdPs (notably Azure AD when token-exchange downscoping) emit
 * an array — accept both.
 */
function extractScopes(payload: JWTPayload): string[] {
  const raw =
    (payload as { scope?: unknown; scp?: unknown }).scope ?? (payload as { scp?: unknown }).scp;
  if (raw == null) return [];
  if (typeof raw === "string") {
    return raw
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  if (Array.isArray(raw)) {
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item === "string" && item.length > 0) out.push(item);
    }
    return out;
  }
  return [];
}

function stringClaim(payload: JWTPayload, key: string): string | null {
  const v = (payload as Record<string, unknown>)[key];
  return typeof v === "string" && v.length > 0 ? v : null;
}

function mapJoseError(err: unknown): OAuthVerificationError {
  if (err instanceof OAuthVerificationError) return err;
  if (err instanceof joseErrors.JWTExpired) {
    return new OAuthVerificationError("expired", "token has expired", { cause: err });
  }
  if (err instanceof joseErrors.JWTClaimValidationFailed) {
    const code =
      err.claim === "iss"
        ? "invalid_issuer"
        : err.claim === "aud"
          ? "invalid_audience"
          : "invalid_token";
    return new OAuthVerificationError(code, err.message, { cause: err });
  }
  if (
    err instanceof joseErrors.JWSSignatureVerificationFailed ||
    err instanceof joseErrors.JWSInvalid ||
    err instanceof joseErrors.JWTInvalid ||
    err instanceof joseErrors.JOSEAlgNotAllowed
  ) {
    return new OAuthVerificationError("invalid_token", err.message, { cause: err });
  }
  // Discovery / network failures bubble up as discovery_failed already.
  if (
    err instanceof joseErrors.JWKSNoMatchingKey ||
    err instanceof joseErrors.JWKSMultipleMatchingKeys
  ) {
    return new OAuthVerificationError("invalid_token", err.message, { cause: err });
  }
  return new OAuthVerificationError(
    "invalid_token",
    err instanceof Error ? err.message : "token verification failed",
    { cause: err },
  );
}
