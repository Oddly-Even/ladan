/**
 * Seed a collection together with a knowledge endpoint over it.
 *
 * Collections no longer auto-create a paired `mcp_server` row: a service
 * channel's endpoint is derived from the channel, and configured endpoints are
 * a hand-made specialist surface. Tests that genuinely exercise the
 * `/mcp/{slug}` family still need one, so they build the pair explicitly here
 * rather than leaning on a product behaviour that is gone.
 *
 * Tests that only need a corpus call `createCollection` directly.
 */
import {
  createCollection,
  type CollectionPublic,
  type CreateCollectionInput,
} from "@/lib/providers/collections";
import { createMcpServerFromTemplate, type McpServerPublic } from "@/lib/mcp/mcp-servers";

export async function seedCollectionWithEndpoint(
  input: CreateCollectionInput,
): Promise<{ collection: CollectionPublic; mcpServer: McpServerPublic }> {
  const collection = await createCollection(input);
  const mcpServer = await createMcpServerFromTemplate({
    slug: `knowledge-${collection.slug}`.slice(0, 80),
    name: collection.name,
    templateId: "knowledge",
    parameterValues: { collections: [collection.slug], enable_file_ingest: true },
    auth: { mode: "api_key" },
  });
  return { collection, mcpServer };
}
