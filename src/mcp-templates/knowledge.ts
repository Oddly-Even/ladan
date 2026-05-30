/**
 * Standard "Knowledge search" template — the template-backed equivalent of
 * the original single-tool `search_knowledge` MCP. Operators pick the
 * Collections they want to expose and get a working MCP endpoint.
 *
 * Adding `get_document` / `list_sources` here is straightforward once the
 * corresponding tool kinds are registered in `TOOL_KIND_BUILDERS`.
 */
import { defineMcpTemplate } from "@/lib/mcp/templates";
import type { TemplateToolDef } from "@/lib/mcp/templates/types";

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
    enable_deep_retrieve: {
      type: "boolean",
      label: "Expose deep_retrieve",
      description:
        "Add a multi-hop deep_retrieve tool (retrieve → grade → refine loop) alongside search_knowledge, for hard or broad questions. Requires a judge model below.",
      defaultValue: false,
    },
    judge_model_id: {
      type: "completion_model_single",
      label: "Deep-retrieve judge model",
      description:
        "Completion model that plans queries and grades passage relevance inside the deep_retrieve loop. Required when deep_retrieve is enabled.",
      required: false,
    },
  },
  setup: {
    kind: "parameter_form",
  },
  materialize(params) {
    const collections = (params.collections as string[]) ?? [];
    const tools: TemplateToolDef[] = [
      {
        kind: "search_knowledge",
        collections,
        resultUi: params.result_ui === true,
        descriptionOverride: { enabled: true, helperGeneration: true },
      },
    ];
    if (params.enable_deep_retrieve === true) {
      const judgeModelId = typeof params.judge_model_id === "string" ? params.judge_model_id : "";
      if (!judgeModelId) {
        throw new Error("enable_deep_retrieve requires a judge model (judge_model_id)");
      }
      tools.push({
        kind: "deep_retrieve",
        collections,
        completionModelId: judgeModelId,
        descriptionOverride: { enabled: true, helperGeneration: true },
      });
    }
    return tools;
  },
});
