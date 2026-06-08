/**
 * OIDC client for **operator login** — distinct from the OAuth resource-
 * server verifier under `src/lib/auth/oauth/` (which validates JWTs that
 * inbound MCP requests present). This module drives the
 * authorization-code-with-PKCE flow that ends with an id_token Ladan
 * exchanges into a session cookie.
 *
 * The flow:
 *   1. `/api/auth/oidc/start` calls `buildAuthorizeUrl` + sets a
 *      short-lived state cookie carrying `state` and `code_verifier`.
 *   2. The IdP redirects back to `/api/auth/oidc/callback?code=...&state=...`.
 *   3. The callback reads the state cookie, validates the state param,
 *      calls `exchangeCodeForTokens`, verifies the id_token, and either
 *      provisions or refreshes a `source='idp'` user row via
 *      `upsertIdpUser`.
 *
 * Discovery + JWKS are shared with the resource-server verifier — same
 * `getJwks` cache, same `verifyJwt` primitive.
 */
import { createHash, randomBytes } from "node:crypto";
import { jwtVerify } from "jose";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";
import { getJwks } from "@/lib/auth/oauth/discovery";
import { OAuthVerificationError, type CallerIdentity } from "@/lib/auth/oauth/types";

const ALLOWED_ALGORITHMS = ["RS256", "ES256", "PS256", "EdDSA"] as const;

/** Where in the deployment the IdP should send the auth-code callback. */
export function operatorRedirectUri(): string {
  const base = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  return `${base}/api/auth/oidc/callback`;
}

/**
 * Returns the operator-login config (issuer + client id + scopes) or
 * `null` when `OAUTH_ISSUER` / `OAUTH_CLIENT_ID` aren't configured. The
 * login form uses the null case to decide whether to render the "Sign in
 * with IdP" button.
 */
export type OperatorIdpConfig = {
  issuer: string;
  clientId: string;
  clientSecret: string | null;
  scopes: string[];
  jwksUriOverride: string | null;
};

export function loadOperatorIdpConfig(): OperatorIdpConfig | null {
  const cfg = loadConfig();
  if (!cfg.OAUTH_ISSUER || !cfg.OAUTH_CLIENT_ID) return null;
  return {
    issuer: cfg.OAUTH_ISSUER,
    clientId: cfg.OAUTH_CLIENT_ID,
    clientSecret: cfg.OAUTH_CLIENT_SECRET ?? null,
    scopes: cfg.OAUTH_OPERATOR_SCOPES.split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
    jwksUriOverride: cfg.OAUTH_JWKS_URI ?? null,
  };
}

export type PkceMaterial = {
  state: string;
  codeVerifier: string;
  codeChallenge: string;
};

/**
 * Mint a fresh state + PKCE code-verifier/challenge pair. The caller
 * stashes `state` + `codeVerifier` in a signed short-lived cookie so the
 * callback can validate the round-trip and exchange the code.
 */
export function buildPkceMaterial(): PkceMaterial {
  const state = randomBytes(16).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { state, codeVerifier, codeChallenge };
}

/**
 * Build the IdP's `/authorize` URL by fetching the discovery doc once
 * (cached) and appending the standard auth-code-with-PKCE query string.
 * Throws if the discovery doc doesn't list `authorization_endpoint`.
 */
export async function buildAuthorizeUrl(input: {
  config: OperatorIdpConfig;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): Promise<string> {
  const authorizationEndpoint = await discoverAuthorizationEndpoint(input.config.issuer);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: input.config.clientId,
    redirect_uri: input.redirectUri,
    scope: input.config.scopes.join(" "),
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256",
  });
  return `${authorizationEndpoint}?${params.toString()}`;
}

/**
 * Exchange the authorization code for a token set. Uses
 * `client_secret_post` when `clientSecret` is set; falls back to a
 * public-client request otherwise (the IdP must accept that —
 * `client_secret_basic` is intentionally not implemented here yet).
 */
export type IdpTokens = {
  accessToken: string;
  idToken: string;
  tokenType: string;
  expiresIn: number | null;
  scope: string | null;
};

export async function exchangeCodeForTokens(input: {
  config: OperatorIdpConfig;
  redirectUri: string;
  code: string;
  codeVerifier: string;
}): Promise<IdpTokens> {
  const tokenEndpoint = await discoverTokenEndpoint(input.config.issuer);
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: input.config.clientId,
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: input.codeVerifier,
  });
  if (input.config.clientSecret) {
    body.set("client_secret", input.config.clientSecret);
  }
  let res: Response;
  try {
    res = await fetch(tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    logger.warn({ tokenEndpoint, err }, "oidc: token exchange network error");
    throw new OAuthVerificationError("discovery_failed", "token exchange network error", {
      cause: err,
    });
  }
  if (!res.ok) {
    let errBody: unknown = null;
    try {
      errBody = await res.json();
    } catch {
      // ignore
    }
    logger.warn({ status: res.status, body: errBody }, "oidc: token exchange rejected");
    throw new OAuthVerificationError("invalid_token", `token exchange failed (${res.status})`);
  }
  const json = (await res.json()) as Record<string, unknown>;
  const idToken = json.id_token;
  const accessToken = json.access_token;
  if (typeof idToken !== "string" || idToken.length === 0) {
    throw new OAuthVerificationError("invalid_token", "token response missing id_token");
  }
  if (typeof accessToken !== "string" || accessToken.length === 0) {
    throw new OAuthVerificationError("invalid_token", "token response missing access_token");
  }
  return {
    accessToken,
    idToken,
    tokenType: typeof json.token_type === "string" ? json.token_type : "Bearer",
    expiresIn: typeof json.expires_in === "number" ? json.expires_in : null,
    scope: typeof json.scope === "string" ? json.scope : null,
  };
}

/**
 * Verify the id_token. Uses the same JWKS cache as the resource-server
 * verifier; audience here is the operator client_id, not an MCP resource.
 * Returns the same `CallerIdentity` shape the resource-server emits so
 * downstream code (audit, upsertIdpUser) stays uniform.
 */
export async function verifyIdToken(input: {
  config: OperatorIdpConfig;
  idToken: string;
}): Promise<CallerIdentity> {
  const jwks = await getJwks(input.config.issuer, input.config.jwksUriOverride);
  const { payload } = await jwtVerify(input.idToken, jwks, {
    issuer: input.config.issuer,
    audience: input.config.clientId,
    algorithms: [...ALLOWED_ALGORITHMS],
    clockTolerance: loadConfig().OAUTH_CLOCK_TOLERANCE_SECONDS,
  });
  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    throw new OAuthVerificationError("invalid_token", "id_token missing sub");
  }
  if (typeof payload.iss !== "string" || payload.iss.length === 0) {
    throw new OAuthVerificationError("invalid_token", "id_token missing iss");
  }
  const scopes = extractScopes(payload);
  return {
    sub: payload.sub,
    email: stringClaim(payload, "email"),
    name: stringClaim(payload, "name"),
    preferredUsername: stringClaim(payload, "preferred_username"),
    issuer: payload.iss,
    scopes,
    // Operator login maps privilege via scopes (see roleFromScopes), not via
    // role/group claims — those are the end-user plane. Leave them empty here.
    roles: [],
    groups: [],
    tenant: null,
    assurance: "verified",
    source: "oauth",
    raw: payload,
  };
}

function extractScopes(payload: Record<string, unknown>): string[] {
  const raw = payload.scope ?? payload.scp;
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

function stringClaim(payload: Record<string, unknown>, key: string): string | null {
  const v = payload[key];
  return typeof v === "string" && v.length > 0 ? v : null;
}

// ---------------------------------------------------------------------------
// Discovery helpers — separate from src/lib/auth/oauth/discovery.ts since
// the resource-server verifier only needs `jwks_uri`, while the operator
// login flow also needs `authorization_endpoint` + `token_endpoint`.
// Re-fetches the same doc per call; cheap enough at one-per-login.
// ---------------------------------------------------------------------------

type DiscoveryDoc = {
  authorization_endpoint?: string;
  token_endpoint?: string;
  jwks_uri?: string;
};

const discoveryCache = new Map<string, { doc: DiscoveryDoc; expiresAt: number }>();
const DISCOVERY_TTL_MS = 10 * 60 * 1000;

async function fetchDiscovery(issuer: string): Promise<DiscoveryDoc> {
  const now = Date.now();
  const cached = discoveryCache.get(issuer);
  if (cached && cached.expiresAt > now) return cached.doc;
  const url = `${trimTrailingSlash(issuer)}/.well-known/openid-configuration`;
  const res = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) {
    throw new OAuthVerificationError(
      "discovery_failed",
      `OIDC discovery returned ${res.status} for issuer ${issuer}`,
    );
  }
  const doc = (await res.json()) as DiscoveryDoc;
  discoveryCache.set(issuer, { doc, expiresAt: now + DISCOVERY_TTL_MS });
  return doc;
}

async function discoverAuthorizationEndpoint(issuer: string): Promise<string> {
  const doc = await fetchDiscovery(issuer);
  if (!doc.authorization_endpoint) {
    throw new OAuthVerificationError(
      "discovery_failed",
      `OIDC discovery doc missing authorization_endpoint for ${issuer}`,
    );
  }
  return doc.authorization_endpoint;
}

async function discoverTokenEndpoint(issuer: string): Promise<string> {
  const doc = await fetchDiscovery(issuer);
  if (!doc.token_endpoint) {
    throw new OAuthVerificationError(
      "discovery_failed",
      `OIDC discovery doc missing token_endpoint for ${issuer}`,
    );
  }
  return doc.token_endpoint;
}

function trimTrailingSlash(s: string): string {
  return s.endsWith("/") ? s.slice(0, -1) : s;
}

export function _resetOidcDiscoveryCache(): void {
  discoveryCache.clear();
}
