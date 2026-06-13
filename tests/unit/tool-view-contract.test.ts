/**
 * Display contract for the operator tool-surface cards (the endpoint detail page
 * and the create wizard both render `enrichToolView`). Every tool a template can
 * materialize — including the per-op management/openwebui tools — must resolve a
 * real human title (not the bare `kind`), annotations, and an LLM-facing
 * description. This guards the gap that previously left `describe_scope` with no
 * description/annotations and every `management_op` card titled "management_op":
 * a new tool kind that forgets its `TOOL_KIND_METADATA` entry (or op-registry
 * wiring) fails here instead of shipping a blank card.
 */
import { describe, it, expect } from "vitest";
import "@/mcp-templates"; // register built-ins
import { listMcpTemplates } from "@/lib/mcp/templates/registry";
import { enrichToolView } from "@/lib/mcp/templates/tool-view";
import type { McpTemplateParameter } from "@/lib/mcp/templates/types";

/** Maximal-but-valid param value so `materialize` emits every tool. */
function synthValue(decl: McpTemplateParameter): unknown {
  switch (decl.type) {
    case "boolean":
      return true; // turn every optional feature ON
    case "number":
      return decl.defaultValue ?? decl.min ?? 1;
    case "collection_list":
      return ["dummy-collection"];
    case "collection_single":
      return "dummy-collection";
    case "completion_model_single":
    case "embedding_model_single":
    case "rerank_model_single":
    case "transcription_model_single":
      return "dummy-model-id";
    case "string":
    case "secret":
    case "municipality":
      return "x";
  }
}

function synthParams(parameters: Record<string, McpTemplateParameter>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(parameters).map(([key, decl]) => [key, synthValue(decl)]),
  );
}

describe("tool-card display contract", () => {
  const templates = listMcpTemplates();

  for (const template of templates) {
    describe(template.id, () => {
      const defs = template.materialize(synthParams(template.parameters));

      it("every tool resolves a real title, annotations, and description", () => {
        const violations: string[] = [];
        for (const def of defs) {
          const view = enrichToolView(def, { locale: "en" });
          if (view.title === def.kind || view.title.trim() === "") {
            violations.push(`${view.name} (${def.kind}): title falls back to the bare kind`);
          }
          if (!view.annotations) violations.push(`${view.name} (${def.kind}): no annotations`);
          if (!view.defaultDescription)
            violations.push(`${view.name} (${def.kind}): no description`);
        }
        expect(violations).toEqual([]);
      });
    });
  }
});
