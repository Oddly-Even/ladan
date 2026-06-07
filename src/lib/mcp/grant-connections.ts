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
 *    endpoint serving each, intersected with what the grant is authorized to
 *    reach. A restricted grant's explicitly-chosen non-universal servers (a
 *    template/freeform endpoint the operator picked on purpose) are kept too.
 *  - **Unrestricted grant** (no collection rows): fall back to the server axis —
 *    every reachable `api_key`-mode data endpoint, exactly as before.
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
  scopeKind: "all" | "restricted";
  mcpServerIds: string[];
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
  // Every api_key-mode data endpoint (system endpoints excluded), narrowed to
  // what this grant is authorized to reach.
  const dataServers = servers.filter((s) => s.authMode === "api_key" && !isSystemEndpoint(s));
  const reachable =
    grant.scopeKind === "all"
      ? dataServers
      : dataServers.filter((s) => grant.mcpServerIds.includes(s.id));

  // No collection ceiling ⇒ the grant isn't anchored to knowledge bases; the
  // best we can say is "every endpoint you can reach" (the server axis).
  if (grant.collectionIds.length === 0) {
    return { endpoints: reachable.map(toEndpoint), spansMultipleModels: false };
  }

  const modelIds = await embeddingModelIdsForCollections(grant.collectionIds);
  const byId = new Map<string, McpServerPublic>();
  // The universal endpoint per model the grant's collections live on.
  for (const s of reachable) {
    if (s.kind === "universal" && s.embeddingModelId && modelIds.has(s.embeddingModelId)) {
      byId.set(s.id, s);
    }
  }
  // A restricted grant's explicit non-universal picks are deliberate operator
  // choices — keep them so a scoped template/freeform endpoint isn't hidden.
  if (grant.scopeKind === "restricted") {
    for (const s of reachable) {
      if (s.kind !== "universal") byId.set(s.id, s);
    }
  }

  return {
    endpoints: [...byId.values()].map(toEndpoint),
    spansMultipleModels: modelIds.size > 1,
  };
}
