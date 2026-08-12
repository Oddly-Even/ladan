/**
 * Request resolution for the `/mcp/{slug}` family — which, after the
 * services-only consolidation, serves exactly the code-registered system
 * mounts (`management`, `grounding`; see `src/lib/mcp/system-mounts.ts`).
 * The configured-endpoint generation (`mcp_server` rows, templates) is gone:
 * every product surface is a service channel's derived runtime endpoint
 * (`/mcp/runtime/{channelRef}`, `src/lib/runtime/`).
 *
 * Source: docs/runtime-endpoint.md.
 */
import type { CallerIdentity, OAuthVerificationErrorCode } from "@/lib/auth/oauth/types";
import {
  narrowCollectionCeilingForSubject,
  resolveApiKey,
  resolveApiKeyGrant,
  type ApiKeyCeiling,
} from "@/lib/auth/api-keys";
import { getSystemMount, type SystemMount } from "@/lib/mcp/system-mounts";

/**
 * Per-request auth resolution for the `/mcp/{slug}` route handler. A mount
 * authenticates exactly like an `api_key`-mode endpoint: any mcp-surface
 * bearer is accepted, and what the caller then sees is its own capability
 * ceiling (`management` is explicit-only, so only deliberately scoped grants
 * reach those tools).
 */
export type ResolveMcpServerSuccess = {
  ok: true;
  id: string;
  slug: string;
  authMode: "api_key";
  identity: CallerIdentity | null;
  /** Resolved `api_key.id`. */
  apiKeyId: string | null;
  /**
   * The resolved key's collection + capability ceiling. Resolved once here so
   * the per-request server build can clamp retrieval collections + filter
   * tools by capability without re-querying. An unscoped key resolves to
   * `{ collectionIds: null, capabilities: null }` (both axes unrestricted).
   */
  keyCeiling: ApiKeyCeiling | null;
  /** Audience for `WWW-Authenticate.resource` (never set on mounts). */
  audience: string | null;
  /** Effective scopes a JWT had to carry (never set on mounts). */
  effectiveScopes: string[];
  /** The resolved mount — the route threads its `resolveTools` + `exposureFor`. */
  mount?: SystemMount;
};

export type ResolveMcpServerFailure = {
  ok: false;
  code: OAuthVerificationErrorCode;
  message: string;
  missingScopes?: string[];
  /** Audience to include in `WWW-Authenticate.resource` (best-effort). */
  audience: string | null;
  /** Slug if the surface was found, for PRM URL construction. */
  slug: string | null;
};

export type ResolveMcpServerResult = ResolveMcpServerSuccess | ResolveMcpServerFailure;

/**
 * Caller credential context threaded into the per-request server build —
 * shared by the mounts, the runtime channels, and the in-process clients.
 */
export type McpCallerAccess = {
  /** Resolved api_key.id when the caller authenticated with an api key. */
  apiKeyId: string | null;
  /** OAuth identity (with scopes) when the caller authenticated via JWT. */
  identity: CallerIdentity | null;
  /**
   * The resolved key's collection + capability ceiling (api_key callers only).
   * Threaded from the resolver so the per-request server build clamps
   * retrieval collections + filters tools by capability without re-querying.
   * Null/absent ⇒ no key ceiling applies (oauth/none, or a non-route caller
   * like the playground that bypasses scope).
   */
  keyCeiling?: ApiKeyCeiling | null;
};

const BEARER_PREFIX = "Bearer ";

/**
 * The `api_key` bearer authentication a system mount runs: header → prefix
 * probe + verify → mcp-surface gate → cached grant load → machine-to-machine
 * ABAC narrowing. Also used by the derived OpenWebUI-admin surface
 * (`src/lib/mcp/openwebui-admin.ts`).
 */
export async function authenticateApiKeyBearer(
  request: Request,
  slug: string,
): Promise<{ ok: true; apiKeyId: string; keyCeiling: ApiKeyCeiling } | ResolveMcpServerFailure> {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith(BEARER_PREFIX)) {
    return {
      ok: false,
      code: "missing_bearer",
      message: "missing Authorization: Bearer header",
      audience: null,
      slug,
    };
  }
  const token = header.slice(BEARER_PREFIX.length).trim();
  const resolved = await resolveApiKey(token);
  if (!resolved) {
    return {
      ok: false,
      code: "invalid_token",
      message: "bearer not recognised or revoked",
      audience: null,
      slug,
    };
  }
  if (!resolved.surfaces.includes("mcp")) {
    return {
      ok: false,
      code: "insufficient_scope",
      message: "this grant's bearer is not valid on the MCP surface",
      audience: null,
      slug,
    };
  }
  const grant = await resolveApiKeyGrant(resolved.apiKeyId);
  if (!grant) {
    return {
      ok: false,
      code: "invalid_token",
      message: "bearer not recognised or revoked",
      audience: null,
      slug,
    };
  }
  const keyCeiling = await narrowCollectionCeilingForSubject(grant, grant.ceiling, null);
  return { ok: true, apiKeyId: resolved.apiKeyId, keyCeiling };
}

export async function resolveMcpServerForRequest(
  slug: string,
  request: Request,
): Promise<ResolveMcpServerResult> {
  const mount = getSystemMount(slug);
  if (!mount) {
    // Unknown slug: the same shape a bad bearer gets, so the route surface is
    // no oracle for which slugs exist.
    return {
      ok: false,
      code: "invalid_token",
      message: `no MCP surface at "${slug}"`,
      audience: null,
      slug: null,
    };
  }
  const auth = await authenticateApiKeyBearer(request, slug);
  if (!auth.ok) return auth;
  return {
    ok: true,
    id: mount.surfaceId,
    slug: mount.slug,
    authMode: "api_key",
    identity: null,
    apiKeyId: auth.apiKeyId,
    keyCeiling: auth.keyCeiling,
    audience: null,
    effectiveScopes: [],
    mount,
  };
}
