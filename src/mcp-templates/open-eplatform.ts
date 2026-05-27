/**
 * "Municipal e-services (Open ePlatform)" template.
 *
 * Materializes a single `search_eservices` tool scoped to one Open
 * ePlatform Collection. Each search hit already carries
 * `municipality_name` (resolved per-page from the source URL → SKL
 * registry at crawl time), so the template doesn't need a separate
 * operator-supplied display name — it would only restate what the
 * data already says.
 *
 * One Collection per server by design — multi-Collection search across
 * different municipalities would force us to rank across embedding-model
 * spaces, which we don't do anywhere else either. Operators with multiple
 * municipalities run multiple MCP servers.
 */
import { defineMcpTemplate } from "@/lib/mcp/templates";

export default defineMcpTemplate({
  id: "open-eplatform",
  name: "Municipal e-services (Open ePlatform)",
  description:
    "Search a municipality's Open ePlatform e-service catalog. Returns structured records per service (name, description, category, login flag, click-through URL).",
  parameters: {
    collection: {
      type: "collection_single",
      label: "Collection",
      description:
        "Collection that holds the Open ePlatform crawl for this municipality. The collection's sources must all use crawlType=open_eplatform.",
      required: true,
    },
  },
  materialize(params) {
    const collection = params.collection as string;
    return [
      {
        kind: "search_eservices",
        collections: [collection],
      },
    ];
  },
});
