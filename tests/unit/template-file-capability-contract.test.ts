/**
 * Invariant guard pairing with the runtime gate: file intake is a
 * derive-from-tools capability, so any template that materializes the file
 * intake kind MUST carry a resolved embedding model (the upload path reads it
 * off the materialized tool), and audio intake (a `transcriptionModelId`) is
 * only legitimate when the template declares a transcription-model parameter.
 * Also asserts per-template tool-name uniqueness (the within-server collision
 * guard, checked here against the synthetic full-params materialization).
 */
import { describe, it, expect } from "vitest";
import "@/mcp-templates"; // register built-ins
import { listMcpTemplates } from "@/lib/mcp/templates/registry";
import { toolNameForTemplateTool } from "@/lib/mcp/templates/description-policy";
import type { McpTemplateParameter } from "@/lib/mcp/templates/types";

/** Synthesize a maximal-but-valid param value so `materialize` runs every branch. */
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

describe("template file-intake capability contract", () => {
  const templates = listMcpTemplates();

  it("registers built-in templates", () => {
    expect(templates.length).toBeGreaterThan(0);
  });

  for (const template of templates) {
    describe(template.id, () => {
      const defs = template.materialize(synthParams(template.parameters));

      it("produces unique tool names", () => {
        const names = defs.map((d) => toolNameForTemplateTool(d));
        expect(new Set(names).size).toBe(names.length);
      });

      it("every file-intake tool carries a resolved embedding model", () => {
        for (const def of defs) {
          if (def.kind === "file_workbench_ingest_url") {
            expect(def.embeddingModelId).toBeTruthy();
          }
        }
      });

      it("audio intake (transcriptionModelId) only when a transcription param is declared", () => {
        const hasTranscriptionParam = Object.values(template.parameters).some(
          (p) => p.type === "transcription_model_single",
        );
        for (const def of defs) {
          if (def.kind === "file_workbench_ingest_url" && def.transcriptionModelId) {
            expect(hasTranscriptionParam).toBe(true);
          }
        }
      });
    });
  }
});
