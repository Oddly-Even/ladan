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
  description: "Standard semantic search over a set of Collections. Exposes search_knowledge.",
  tags: [{ key: "template:knowledge", label: "Knowledge search", kind: "system" }],
  parameters: {
    collections: {
      type: "collection_list",
      label: "Collections",
      description: "Collections this server searches over. Must share an embedding model.",
      required: true,
      minItems: 1,
    },
    result_ui: {
      type: "boolean",
      label: "Interactive result cards",
      description:
        "Attach an MCP App that renders results as clickable cards in hosts that support MCP Apps. Other hosts are unaffected.",
      defaultValue: false,
    },
  },
  setup: {
    kind: "parameter_form",
  },
  materialize(params) {
    const collections = (params.collections as string[]) ?? [];
    return [
      {
        kind: "search_knowledge",
        collections,
        resultUi: params.result_ui === true,
        descriptionOverride: { enabled: true, helperGeneration: true },
      },
    ];
  },
});
