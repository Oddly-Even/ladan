/**
 * Resolve a grant to the MCP endpoint URL(s) you actually connect to.
 *
 * A grant (`api_key`) is the access object an operator hands to a plane — Claude
 * Code, opencode, a custom agent, a paired chat platform. What it never spelled
 * out before was: given the knowledge bases this grant was scoped to, *which URL
 * do I point the client at?* That answer is non-trivial because the transport is
 * the per-embedding-model **universal endpoint** (`/mcp/universal-{seq}`), so a
 * grant scoped to collections that sit on *different* embedding models resolves
 * to *more than one* endpoint.
 *
 * Resolution:
 *  - **Collection-scoped grant** (has `api_key_collection` rows): walk the
 *    collections to their distinct embedding models and return the universal
 *    endpoint serving each.
 *  - **Unrestricted grant** (no collection rows): every `api_key`-mode data
 *    endpoint (any mcp-surface grant authorizes on all of them).
 *
 * System endpoints (management, grounding) are deployment infrastructure, never
 * a grant's own data endpoints, so they're filtered out throughout.
 */
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection } from "@/lib/db/schema";
import { isSystemEndpoint, mcpEndpointFor, type McpServerPublic } from "@/lib/mcp/mcp-servers";

/** One connectable endpoint, shaped for the Connect panel (`ConnectEndpoint`). */
export type GrantEndpoint = {
  slug: string;
  name: string;
  mcpUrl: string;
  openApiUrl: string;
};

export type GrantConnections = {
  endpoints: GrantEndpoint[];
  /**
   * True when the grant's collections span more than one embedding model and so
   * resolve to more than one universal endpoint — the surface that explains why
   * the operator sees multiple URLs.
   */
  spansMultipleModels: boolean;
};

/** The grant axes this resolver reads (a subset of `ApiKeyWithScope`). */
export type GrantConnectionInput = {
  /** Collection ceiling. `[]` ⇒ unrestricted on the collection axis. */
  collectionIds: string[];
};

function toEndpoint(s: McpServerPublic): GrantEndpoint {
  const mcpUrl = mcpEndpointFor(s.slug);
  return { slug: s.slug, name: s.name, mcpUrl, openApiUrl: `${mcpUrl}/openapi.json` };
}

/** Distinct embedding-model ids backing the given collections. */
async function embeddingModelIdsForCollections(collectionIds: string[]): Promise<Set<string>> {
  if (collectionIds.length === 0) return new Set();
  const rows = await db
    .select({ embeddingModelId: collection.embeddingModelId })
    .from(collection)
    .where(inArray(collection.id, collectionIds));
  return new Set(rows.map((r) => r.embeddingModelId));
}

export async function resolveGrantConnections(
  grant: GrantConnectionInput,
  servers: McpServerPublic[],
): Promise<GrantConnections> {
  // Every api_key-mode data endpoint (system endpoints excluded) accepts any
  // mcp-surface grant; what the grant SEES there is its own ceiling.
  const dataServers = servers.filter((s) => s.authMode === "api_key" && !isSystemEndpoint(s));

  // No collection ceiling ⇒ the grant isn't anchored to knowledge bases; the
  // best we can say is "every data endpoint".
  if (grant.collectionIds.length === 0) {
    return { endpoints: dataServers.map(toEndpoint), spansMultipleModels: false };
  }

  // The universal endpoint per model the grant's collections live on.
  const modelIds = await embeddingModelIdsForCollections(grant.collectionIds);
  const endpoints = dataServers.filter(
    (s) => s.kind === "universal" && s.embeddingModelId && modelIds.has(s.embeddingModelId),
  );

  return {
    endpoints: endpoints.map(toEndpoint),
    spansMultipleModels: modelIds.size > 1,
  };
}
