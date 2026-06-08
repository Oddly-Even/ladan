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
import { decodeProtectedHeader, errors as joseErrors, jwtVerify, type JWTPayload } from "jose";
import { logger } from "@/lib/logger";
import { getClaimByPath, normalizeNameList } from "@/lib/auth/identity/normalize";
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

  // Decode the protected header (signature NOT verified yet) for diagnostic
  // logging — `alg` + `kid` are the two values an operator needs when
  // tracking down "why doesn't this token validate". The full payload stays
  // unverified at this point, so we don't trust it for anything user-facing.
  const header = safeDecodeHeader(token);
  logger.debug(
    {
      issuer: config.issuer,
      audience,
      effectiveRequiredScopes,
      tokenAlg: header?.alg ?? null,
      tokenKid: header?.kid ?? null,
    },
    "oauth: jwt verify start",
  );

  const jwks = await getJwks(config.issuer, config.jwksUri);

  let payload: JWTPayload;
  try {
    const verified = await jwtVerify(token, jwks, {
      issuer: config.issuer,
      audience,
      algorithms: [...ALLOWED_ALGORITHMS],
      clockTolerance: config.clockToleranceSeconds,
    });
    payload = verified.payload;
  } catch (err) {
    const mapped = mapJoseError(err);
    logger.warn(
      {
        issuer: config.issuer,
        audience,
        code: mapped.code,
        tokenAlg: header?.alg ?? null,
        tokenKid: header?.kid ?? null,
        joseClass: err instanceof Error ? err.constructor.name : typeof err,
        joseMessage: err instanceof Error ? err.message : String(err),
      },
      "oauth: jwt verify failed",
    );
    throw mapped;
  }

  const scopes = extractScopes(payload);
  if (effectiveRequiredScopes.length > 0) {
    const missing = effectiveRequiredScopes.filter((s) => !scopes.includes(s));
    if (missing.length > 0) {
      logger.warn(
        {
          issuer: config.issuer,
          audience,
          sub: typeof payload.sub === "string" ? payload.sub : null,
          required: effectiveRequiredScopes,
          presented: scopes,
          missing,
        },
        "oauth: insufficient scope",
      );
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

  const identity: CallerIdentity = {
    sub: payload.sub,
    email: stringClaim(payload, "email"),
    name: stringClaim(payload, "name"),
    preferredUsername: stringClaim(payload, "preferred_username"),
    issuer: payload.iss,
    scopes,
    roles: config.rolesClaim ? normalizeNameList(getClaimByPath(payload, config.rolesClaim)) : [],
    groups: config.groupsClaim
      ? normalizeNameList(getClaimByPath(payload, config.groupsClaim))
      : [],
    tenant: null,
    assurance: "verified",
    source: "oauth",
    raw: payload,
  };

  logger.info(
    {
      issuer: identity.issuer,
      audience,
      sub: identity.sub,
      // Mask the email — log the local-part length + domain so operators can
      // spot "wrong tenant" issues without dumping PII into the logs.
      email: maskEmail(identity.email),
      hasName: identity.name !== null,
      hasPreferredUsername: identity.preferredUsername !== null,
      scopes,
      // `exp` and `iat` aid debugging clock-skew / replay scenarios.
      exp: typeof payload.exp === "number" ? payload.exp : null,
      iat: typeof payload.iat === "number" ? payload.iat : null,
    },
    "oauth: jwt verified",
  );

  return identity;
}

function safeDecodeHeader(token: string): { alg?: string; kid?: string } | null {
  try {
    const h = decodeProtectedHeader(token);
    return {
      alg: typeof h.alg === "string" ? h.alg : undefined,
      kid: typeof h.kid === "string" ? h.kid : undefined,
    };
  } catch {
    return null;
  }
}

function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const at = email.lastIndexOf("@");
  if (at <= 0) return "***";
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  return `${local.length}@${domain}`;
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
