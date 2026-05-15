/**
 * Standard "Knowledge search" template — the template-backed equivalent of
 * the original single-tool `search_knowledge` MCP. Operators pick the
 * Collections they want to expose and get a working MCP endpoint.
 *
 * Adding `get_document` / `list_sources` here is straightforward once the
 * corresponding tool kinds are registered in `TOOL_KIND_BUILDERS`.
 */
import { defineMcpTemplate } from "@/lib/mcp/templates";

export default defineMcpTemplate({
  id: "knowledge",
  name: "Knowledge search",
  description:
    "Standard semantic search over a set of Collections. Exposes search_knowledge.",
  parameters: {
    collections: {
      type: "collection_list",
      label: "Collections",
      description:
        "Collections this server searches over. Must share an embedding model.",
      required: true,
      minItems: 1,
    },
  },
  materialize(params) {
    const collections = (params.collections as string[]) ?? [];
    return [
      {
        kind: "search_knowledge",
        collections,
      },
    ];
  },
});
