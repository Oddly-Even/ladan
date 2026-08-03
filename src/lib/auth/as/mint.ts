/**
 * Access-token minting for the embedded AS.
 *
 * Tokens are ordinary RFC 9068-shaped JWTs (`typ: "at+jwt"`) signed with the
 * active `as_signing_key`, audience-restricted to one MCP resource. The
 * resource-server verifier accepts them through the local-issuer JWKS
 * short-circuit in `src/lib/auth/oauth/discovery.ts` — everything downstream
 * (scope gate, `CallerIdentity`, ABAC narrowing, audit actor) is the same
 * code path as external-IdP tokens.
 */
import { SignJWT, type JWTPayload } from "jose";

import { asIssuer } from "@/lib/auth/as/issuer";
import { getActiveSigningKey } from "@/lib/auth/as/keys";
import { getClaimByPath } from "@/lib/auth/identity/normalize";
import { loadConfig } from "@/lib/config";

export type MintAccessTokenInput = {
  /** End-user subject, carried through from the verified ID-JAG. */
  sub: string;
  /** Audience of the minted token — the target MCP server's resource identifier. */
  audience: string;
  /** Requesting app's client id. */
  clientId: string;
  /** Scopes to grant (already intersected with the slug's effective scopes). */
  scopes: string[];
  /** Verified ID-JAG payload — source for identity-claim passthrough. */
  idJagPayload: JWTPayload;
};

export type MintedAccessToken = {
  accessToken: string;
  /** Seconds until expiry (AS_ACCESS_TOKEN_TTL_SECONDS). */
  expiresIn: number;
  /** Space-delimited granted scope, for the token response. */
  scope: string;
};

/** Identity claims copied verbatim from the assertion when present. */
const PASSTHROUGH_CLAIMS = ["email", "name", "preferred_username"] as const;

export async function mintAccessToken(input: MintAccessTokenInput): Promise<MintedAccessToken> {
  const config = loadConfig();
  const key = await getActiveSigningKey();
  const expiresIn = config.AS_ACCESS_TOKEN_TTL_SECONDS;

  const claims: Record<string, unknown> = {
    client_id: input.clientId,
    scope: input.scopes.join(" "),
  };
  for (const name of PASSTHROUGH_CLAIMS) {
    const v = input.idJagPayload[name];
    if (typeof v === "string" && v.length > 0) claims[name] = v;
  }
  // Roles/groups passthrough: replicate the deployment's configured claim
  // paths so the resource-server verifier's `getClaimByPath` extraction — and
  // with it ABAC narrowing — sees minted tokens exactly like IdP tokens.
  for (const path of [config.OAUTH_ROLES_CLAIM, config.OAUTH_GROUPS_CLAIM]) {
    if (!path) continue;
    const v = getClaimByPath(input.idJagPayload, path);
    if (v !== undefined && v !== null) setClaimByPath(claims, path, v);
  }

  const accessToken = await new SignJWT(claims)
    .setProtectedHeader({ alg: key.alg, kid: key.kid, typ: "at+jwt" })
    .setIssuer(asIssuer())
    .setSubject(input.sub)
    .setAudience(input.audience)
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime(`${expiresIn}s`)
    .sign(key.privateKey);

  return { accessToken, expiresIn, scope: input.scopes.join(" ") };
}

/** Write `value` at a dot-path, creating intermediate objects (inverse of `getClaimByPath`). */
function setClaimByPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const segments = path.split(".").filter((s) => s.length > 0);
  const leaf = segments[segments.length - 1];
  if (leaf === undefined) return;
  let node = target;
  for (const segment of segments.slice(0, -1)) {
    const next = node[segment];
    if (typeof next === "object" && next !== null && !Array.isArray(next)) {
      node = next as Record<string, unknown>;
    } else {
      const created: Record<string, unknown> = {};
      node[segment] = created;
      node = created;
    }
  }
  node[leaf] = value;
}
