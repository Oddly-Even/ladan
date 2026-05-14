"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth/session";
import { loadCollectionBySlug } from "@/lib/providers/collections";
import {
  addToolToMcpServer,
  createMcpServer,
  loadMcpServerBySlug,
} from "@/lib/mcp/mcp-servers";
import { SEARCH_KNOWLEDGE_KIND } from "@/lib/mcp/tools/search-knowledge";

/**
 * One-click exposure for a Collection: creates an `mcp_server` with the
 * same slug + a `search_knowledge` tool pointing at the collection. Returns
 * the bearer cleartext for one-time reveal.
 *
 * Slug collision is fail-loud: if an `mcp_server` already uses this slug,
 * return an error toast. The operator can attach the existing server
 * manually from `/mcp-servers`. This keeps the Collection-slug ↔ MCP-slug
 * invariant intact instead of silently suffixing.
 *
 * This is the manual subset of the deferred auto-pair-on-create work — when
 * that ships, `createCollection()` will run this same pair inside the
 * collection-creation transaction.
 */
export async function exposeCollectionAsMcpAction(
  collectionSlug: string,
): Promise<{
  mcpServerSlug: string;
  mcpBearerToken: string;
  mcpEndpoint: string;
}> {
  await requireSession();

  const collection = await loadCollectionBySlug(collectionSlug);
  if (!collection) throw new Error(`collection ${collectionSlug} not found`);

  const existing = await loadMcpServerBySlug(collection.slug);
  if (existing) {
    throw new Error(
      `An MCP server with slug "${collection.slug}" already exists. Open MCP servers to attach a search_knowledge tool to it manually.`,
    );
  }

  const server = await createMcpServer({ slug: collection.slug, name: collection.name });
  await addToolToMcpServer({
    mcpServerId: server.id,
    toolKind: SEARCH_KNOWLEDGE_KIND,
    toolName: "search_knowledge",
    config: { collectionIds: [collection.id] },
  });

  revalidatePath("/mcp-servers");
  revalidatePath(`/collections/${collection.slug}`);

  return {
    mcpServerSlug: server.slug,
    mcpBearerToken: server.mcpBearerToken,
    mcpEndpoint: server.mcpEndpoint,
  };
}
