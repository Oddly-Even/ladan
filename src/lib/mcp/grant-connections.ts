/**
 * Resolve a grant to the MCP endpoint URL(s) you actually connect to.
 *
 * A grant (`api_key`) is the access object an operator hands to a plane — Claude
 * Code, opencode, a custom agent, a paired chat platform. What it never spelled
 * out before was: given the knowledge bases this grant was scoped to, *which URL
 * do I point the client at?*
 *
 * Resolution:
 *  - **Collection-scoped grant** (has `api_key_collection` rows): every
 *    `api_key`-mode data endpoint whose template parameters reference at least
 *    one of the ceiling's collections (the paired knowledge endpoint at
 *    minimum, plus any endpoint the operator wired those collections into).
 *  - **Unrestricted grant** (no collection rows): every `api_key`-mode data
 *    endpoint (any mcp-surface grant authorizes on all of them).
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
  grantReachesSystemEndpoint,
  isSystemEndpoint,
  mcpEndpointFor,
  type McpServerPublic,
} from "@/lib/mcp/mcp-servers";
import type { Capability } from "@/lib/mcp/tools/capabilities";

/** One connectable endpoint, shaped for the Connect panel (`ConnectEndpoint`). */
export type GrantEndpoint = {
  slug: string;
  name: string;
  mcpUrl: string;
  openApiUrl: string;
};

export type GrantConnections = {
  endpoints: GrantEndpoint[];
};

/** The grant axes this resolver reads (a subset of `ApiKeyWithScope`). */
export type GrantConnectionInput = {
  /** Collection ceiling. `[]` ⇒ unrestricted on the collection axis. */
  collectionIds: string[];
  /** Capability ceiling. `null` ⇒ every implicit bundle, no explicit-only one. */
  capabilities: Capability[] | null;
};

function toEndpoint(s: McpServerPublic): GrantEndpoint {
  const mcpUrl = mcpEndpointFor(s.slug);
  return { slug: s.slug, name: s.name, mcpUrl, openApiUrl: `${mcpUrl}/openapi.json` };
}

export async function resolveGrantConnections(
  grant: GrantConnectionInput,
  servers: McpServerPublic[],
): Promise<GrantConnections> {
  // Every api_key-mode data endpoint (system endpoints excluded) accepts any
  // mcp-surface grant; what the grant SEES there is its own ceiling.
  const keyedServers = servers.filter((s) => s.authMode === "api_key");
  const dataServers = keyedServers.filter((s) => !isSystemEndpoint(s));
  // The management control plane, for grants that explicitly carry it —
  // reachable on the capability axis, independent of the collection ceiling.
  const systemEndpoints = keyedServers.filter(
    (s) => isSystemEndpoint(s) && grantReachesSystemEndpoint(s, grant.capabilities),
  );

  // No collection ceiling ⇒ the grant isn't anchored to knowledge bases; the
  // best we can say is "every data endpoint".
  if (grant.collectionIds.length === 0) {
    return {
      endpoints: [...dataServers, ...systemEndpoints].map(toEndpoint),
    };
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
    endpoints: [...endpoints, ...systemEndpoints].map(toEndpoint),
  };
}
