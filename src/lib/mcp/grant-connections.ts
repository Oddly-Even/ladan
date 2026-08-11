/**
 * Resolve a grant to the CONFIGURED MCP endpoint URL(s) it can reach.
 *
 * **Post-pivot role: legacy and operator-UI only.** A published service channel
 * serves its own derived endpoint at `/mcp/runtime/{channelRef}`
 * (docs/runtime-endpoint.md), and that URL is what provisioning installs and
 * what the credential reveal hands out. Nothing in the publish path consults
 * this resolver any more. What remains is the `/mcp-servers` surface: showing an
 * operator which hand-made endpoints a grant's bearer happens to authenticate
 * on. `src/app/actions/api-key-playground.ts` answers the same question for the
 * per-endpoint tool preview and keeps its own narrower filter.
 *
 *
 * A grant (`api_key`) is the access object an operator hands to a plane — Claude
 * Code, opencode, a custom agent, a paired chat platform. What it never spelled
 * out before was: given the knowledge bases this grant was scoped to, *which URL
 * do I point the client at?*
 *
 * Resolution:
 *  - **Collection-scoped grant** (a non-empty ceiling): every authenticated
 *    data endpoint whose template parameters reference at least one of the
 *    ceiling's collections (the paired knowledge endpoint at minimum, plus any
 *    endpoint the operator wired those collections into).
 *  - **Unrestricted grant** (`collectionIds: null`): every authenticated data
 *    endpoint (any mcp-surface grant authorizes on all of them).
 *  - **Empty ceiling** (`collectionIds: []`): no data endpoint. The grant
 *    reaches no corpus, so no corpus endpoint can serve it. This is the shape a
 *    collection-less service mints, and it must never widen to "everything".
 *
 * Endpoints carry their `authMode`: on `api_key` endpoints the grant's bearer
 * is the credential; on `oauth`/`enterprise_oauth` endpoints callers present
 * per-user JWTs and the grant only supplies the ceiling + ABAC bindings
 * (`mcp_server.grant_id`). Consumers filter by what they can authenticate.
 *
 * System endpoints (management, grounding) are deployment infrastructure, not
 * data endpoints, so they're filtered out — except the management control
 * plane for a grant that explicitly carries the `management` capability: that
 * grant's whole point is `/mcp/management`, so it resolves there too,
 * regardless of any collection ceiling (the capability axis is orthogonal to
 * the collection axis).
 */
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection } from "@/lib/db/schema";
import {
  collectionSlugCandidates,
  isSystemEndpoint,
  mcpEndpointFor,
  type McpServerPublic,
} from "@/lib/mcp/mcp-servers";
import type { Capability } from "@/lib/mcp/tools/capabilities";

/** Auth modes a resolved endpoint can carry (never `none` — an open endpoint needs no grant). */
export type GrantEndpointAuthMode = "api_key" | "oauth" | "enterprise_oauth";

/** One connectable endpoint, shaped for the Connect panel (`ConnectEndpoint`). */
export type GrantEndpoint = {
  slug: string;
  name: string;
  mcpUrl: string;
  openApiUrl: string;
  /**
   * How the endpoint authenticates callers. `api_key` endpoints take the
   * grant's bearer directly; the oauth modes take per-user JWTs, with the
   * grant supplying the ceiling + ABAC bindings via `mcp_server.grant_id`
   * instead of a wire credential. Consumers that install a static bearer
   * (OpenWebUI, the Connect reveal) must filter to `api_key`; consumers
   * that can broker per-user tokens (Eneo SSO) also take `enterprise_oauth`.
   */
  authMode: GrantEndpointAuthMode;
};

export type GrantConnections = {
  endpoints: GrantEndpoint[];
};

/** The grant axes this resolver reads (a subset of `ApiKeyWithScope`). */
export type GrantConnectionInput = {
  /** Collection ceiling. `null` ⇒ unrestricted; `[]` ⇒ reaches nothing. */
  collectionIds: string[] | null;
  /** Capability ceiling. `null` ⇒ every implicit bundle, no explicit-only one. */
  capabilities: Capability[] | null;
};

function toEndpoint(s: McpServerPublic): GrantEndpoint {
  const mcpUrl = mcpEndpointFor(s.slug);
  return {
    slug: s.slug,
    name: s.name,
    mcpUrl,
    openApiUrl: `${mcpUrl}/openapi.json`,
    authMode: s.authMode as GrantEndpointAuthMode,
  };
}

export async function resolveGrantConnections(
  grant: GrantConnectionInput,
  servers: McpServerPublic[],
): Promise<GrantConnections> {
  // Every authenticated data endpoint (system endpoints excluded) is in play:
  // api_key endpoints accept any mcp-surface grant's bearer, and oauth-mode
  // endpoints expose the same collections to verified per-user callers (the
  // grant supplies their ceiling via `mcp_server.grant_id`, not a bearer).
  // Each endpoint is tagged with its authMode so consumers filter to what
  // their credential model supports. `none`-mode endpoints stay out — they
  // need no grant at all.
  const keyedServers = servers.filter((s) => s.authMode !== "none");
  const dataServers = keyedServers.filter((s) => !isSystemEndpoint(s));
  // The management control plane, for grants that explicitly carry it —
  // reachable on the capability axis, independent of the collection ceiling.
  // It is a code-registered system mount (no `mcp_server` row), so the entry
  // is synthesized rather than filtered from `servers`. The legacy row filter
  // stays for not-yet-migrated deployments mid-upgrade.
  const managementMountUrl = mcpEndpointFor("management");
  const systemEndpoints: GrantEndpoint[] =
    (grant.capabilities?.includes("management") ?? false)
      ? [
          {
            slug: "management",
            name: "Management",
            mcpUrl: managementMountUrl,
            openApiUrl: `${managementMountUrl}/openapi.json`,
            authMode: "api_key",
          },
        ]
      : [];

  // Unrestricted ⇒ the grant isn't anchored to knowledge bases; the best we
  // can say is "every data endpoint".
  if (grant.collectionIds === null) {
    return {
      endpoints: [...dataServers.map(toEndpoint), ...systemEndpoints],
    };
  }
  // An explicit EMPTY ceiling reaches no corpus, so no data endpoint can serve
  // it. Only the capability-axis system endpoints remain.
  if (grant.collectionIds.length === 0) {
    return { endpoints: systemEndpoints };
  }

  // Endpoints whose template parameters reference any ceiling collection.
  const rows = await db
    .select({ slug: collection.slug })
    .from(collection)
    .where(inArray(collection.id, grant.collectionIds));
  const ceilingSlugs = new Set(rows.map((r) => r.slug));
  const endpoints = dataServers.filter((s) =>
    collectionSlugCandidates(s.parameterValues ?? {}).some((slug) => ceilingSlugs.has(slug)),
  );

  return {
    endpoints: [...endpoints.map(toEndpoint), ...systemEndpoints],
  };
}
