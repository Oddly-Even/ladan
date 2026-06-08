/**
 * Generic OAuth 2.1 resource-server types — IdP-agnostic. Ladan accepts
 * JWTs from any compliant IdP configured via the deployment's `OAUTH_*`
 * env vars; per-server differentiation is by scope.
 */
import type { JWTPayload } from "jose";

export type AuthMode = "api_key" | "oauth";

/**
 * How strongly the end-user identity behind a call is established:
 *   - `none`     — no end-user (machine api_key, or trust not enabled).
 *   - `asserted` — claimed by a trusted proxy/integration via forwarded
 *     headers. Only as strong as the bearer's secrecy + network boundary;
 *     spoofable by anyone holding the bearer. See docs/end-user-auth.md.
 *   - `verified` — extracted from a cryptographically verified OAuth2 JWT.
 *     The only spoof-proof tier.
 */
export type IdentityAssurance = "none" | "asserted" | "verified";

/** Where a `CallerIdentity` came from. */
export type IdentitySource = "oauth" | "forwarded_header";

/**
 * Normalized end-user identity, produced by BOTH auth paths:
 *   - the OAuth2 JWT verifier (`assurance:"verified"`, `source:"oauth"`), and
 *   - the forwarded-header resolver (`assurance:"asserted"`,
 *     `source:"forwarded_header"`).
 *
 * `email`, `name`, and `preferredUsername` are best-effort — the IdP / proxy
 * may not include them. `sub` and `issuer` are always present. `roles`,
 * `groups`, and `tenant` drive per-user policy and attribute-based scoping;
 * each defaults to `[]` / `null` when the source carries nothing.
 */
export type CallerIdentity = {
  sub: string;
  email: string | null;
  name: string | null;
  preferredUsername: string | null;
  issuer: string;
  /** Resolved scopes from the token's `scope` claim (string or array form). Empty for headers. */
  scopes: string[];
  /** Normalized role names (OIDC role claim; openwebui single role; eneo comma-split). */
  roles: string[];
  /** Normalized group names (forward-auth groups; OIDC groups claim). */
  groups: string[];
  /** Multi-tenant origin (eneo `X-Eneo-Tenant-*`); null when the source has no tenant. */
  tenant: { id: string | null; name: string | null } | null;
  /** Assurance level — `verified` for the JWT path, `asserted` for headers. */
  assurance: IdentityAssurance;
  /** Origin of this identity. */
  source: IdentitySource;
  /** Full decoded payload for downstream tools that need a less-common claim. */
  raw: JWTPayload;
};

/** Deployment-wide OAuth configuration, loaded from env at boot. */
export type DeploymentOAuthConfig = {
  issuer: string;
  /**
   * Override of the discovered `jwks_uri`. Load-bearing in containerized
   * dev when the IdP's canonical issuer URL isn't reachable from the
   * server's network (frontchannel vs backchannel hostnames). Also
   * supports air-gapped + non-OIDC IdPs. See docs/oauth.md.
   */
  jwksUri: string | null;
  /** Global audience override; when null the verifier requires a per-resource audience. */
  audienceOverride: string | null;
  /** Inherited by every oauth-mode server whose `required_scopes` is NULL. */
  defaultScopes: string[];
  /** Seconds of clock skew tolerated on `exp` / `nbf` validation. */
  clockToleranceSeconds: number;
  /**
   * Dot-path of the JWT claim carrying role names (IdPs differ: `roles`,
   * `realm_access.roles`). Read with both string and array values; a string
   * is comma/space split. Empty string disables role extraction.
   */
  rolesClaim: string;
  /** Dot-path of the JWT claim carrying group names (e.g. `groups`). Empty disables. */
  groupsClaim: string;
};

export type OAuthVerificationErrorCode =
  | "invalid_token"
  | "invalid_audience"
  | "invalid_issuer"
  | "expired"
  | "insufficient_scope"
  | "discovery_failed"
  | "missing_bearer"
  // End-user policy outcomes (shared resolver failure vocabulary):
  //   - subject_required → no end-user presented when the grant requires one (401)
  //   - subject_forbidden → end-user presented but denied / assurance too low (403)
  | "subject_required"
  | "subject_forbidden";

export class OAuthVerificationError extends Error {
  readonly code: OAuthVerificationErrorCode;
  /** Populated only when `code === "insufficient_scope"`. */
  readonly missingScopes: string[];

  constructor(
    code: OAuthVerificationErrorCode,
    message: string,
    options?: { missingScopes?: string[]; cause?: unknown },
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = "OAuthVerificationError";
    this.code = code;
    this.missingScopes = options?.missingScopes ?? [];
  }
}

/**
 * Maps a verifier error code to the HTTP status the spec mandates:
 *   - 401 for "the token can't be authenticated" (invalid signature, wrong
 *     issuer/audience, expired, missing bearer).
 *   - 403 for "authenticated but not allowed" (insufficient scope).
 *
 * Discovery failures are an Ladan-side problem but surface as 401 so the
 * client retries (and the server log captures the upstream error).
 */
export function httpStatusForCode(code: OAuthVerificationErrorCode): 401 | 403 {
  if (code === "insufficient_scope" || code === "subject_forbidden") return 403;
  return 401;
}
