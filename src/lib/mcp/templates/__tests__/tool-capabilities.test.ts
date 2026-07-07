import { describe, expect, it } from "vitest";

// Side-effect import FIRST so the template registry is populated before the
// barrel's heavy materialize→provisioning→registration cycle is re-entered.
// Importing a concrete template module directly would deadlock that cycle.
import "@/mcp-templates";
import { deriveTemplateToolCapabilities, getMcpTemplate } from "@/lib/mcp/templates";

const knowledgeTemplate = getMcpTemplate("knowledge")!;

const flagKeys = (caps: ReturnType<typeof deriveTemplateToolCapabilities>) =>
  caps.toggles.map((t) => t.flagKey);

const toggle = (caps: ReturnType<typeof deriveTemplateToolCapabilities>, key: string) =>
  caps.toggles.find((t) => t.flagKey === key);

describe("deriveTemplateToolCapabilities (knowledge)", () => {
  it("treats search_knowledge + describe_scope as the always-on core tools", () => {
    const caps = deriveTemplateToolCapabilities(knowledgeTemplate, {});
    expect(caps.coreToolDefs.map((d) => d.kind)).toEqual([
      "search_knowledge",
      "describe_scope",
      "ask_user",
    ]);
  });

  it("folds non-gating booleans and stray models into core settings", () => {
    const caps = deriveTemplateToolCapabilities(knowledgeTemplate, {});
    const keys = caps.coreSettings.map(([k]) => k);
    // result_ui only modifies search_knowledge (adds no tool); rerank_model_id is
    // a top-level setting with no gating flag.
    expect(keys).toContain("result_ui");
    expect(keys).toContain("rerank_model_id");
    // A real gating flag must NOT be mistaken for a core setting.
    expect(keys).not.toContain("enable_overview");
  });

  it("exposes the collection list as the data source, not a tool", () => {
    const caps = deriveTemplateToolCapabilities(knowledgeTemplate, {});
    expect(caps.dataSourceParams.map(([k]) => k)).toEqual(["collections"]);
  });

  it("derives one toggle per tool-gating flag", () => {
    const caps = deriveTemplateToolCapabilities(knowledgeTemplate, {});
    expect(flagKeys(caps)).toEqual([
      "enable_deep_retrieve",
      "enable_overview",
      "enable_deep_research",
      "enable_recent_changes",
      "enable_file_upload",
      "enable_feed_search",
      "enable_browse_documents",
      "enable_get_document",
      "enable_get_lineage",
      "enable_expand_context",
      "enable_tabular",
      "enable_estimate_cost",
      "enable_file_ingest",
    ]);
  });

  it("groups the file-upload tools under one flag (prose qa/summarize + uploaded-csv table tools)", () => {
    const caps = deriveTemplateToolCapabilities(knowledgeTemplate, {});
    const fileUpload = toggle(caps, "enable_file_upload");
    expect(fileUpload?.toolDefs.map((d) => d.kind)).toEqual([
      "ingest_url",
      "list_files",
      "delete_file",
      "file_workbench_qa",
      "file_workbench_summarize",
      "file_workbench_inspect_table",
      "file_workbench_query_table",
      "file_workbench_assert_table",
    ]);
  });

  it("attaches dependent model settings to their gating flag", () => {
    const caps = deriveTemplateToolCapabilities(knowledgeTemplate, {});
    expect(toggle(caps, "enable_overview")?.dependents.map(([k]) => k)).toEqual([
      "overview_model_id",
      "overview_rerank_model_id",
      "overview_groundedness_model_id",
    ]);
    expect(toggle(caps, "enable_deep_retrieve")?.dependents.map(([k]) => k)).toEqual([
      "judge_model_id",
      "deep_retrieve_rerank_model_id",
    ]);
  });

  it("flags whether a tool needs inline config to enable", () => {
    const caps = deriveTemplateToolCapabilities(knowledgeTemplate, {});
    // Needs a model → inline config; no dependents → instant toggle.
    expect(toggle(caps, "enable_overview")?.requiresConfig).toBe(true);
    expect(toggle(caps, "enable_deep_retrieve")?.requiresConfig).toBe(true);
    expect(toggle(caps, "enable_browse_documents")?.requiresConfig).toBe(false);
  });

  it("identifies the required (vs optional rerank) dependents by probing materialize", () => {
    const caps = deriveTemplateToolCapabilities(knowledgeTemplate, {});
    // The synthesis/judge models are required; the rerankers are optional.
    expect(toggle(caps, "enable_overview")?.requiredToEnableKeys).toEqual(["overview_model_id"]);
    expect(toggle(caps, "enable_deep_retrieve")?.requiredToEnableKeys).toEqual(["judge_model_id"]);
    // File upload needs the chat model AND the (derived) embedding model.
    expect(toggle(caps, "enable_file_upload")?.requiredToEnableKeys).toEqual(
      expect.arrayContaining(["file_embedding_model_id", "file_completion_model_id"]),
    );
  });

  it("reflects the current enabled state from parameter values", () => {
    const caps = deriveTemplateToolCapabilities(knowledgeTemplate, {
      enable_overview: true,
      overview_model_id: "00000000-0000-0000-0000-000000000000",
    });
    expect(toggle(caps, "enable_overview")?.enabled).toBe(true);
    expect(toggle(caps, "enable_browse_documents")?.enabled).toBe(false);
  });
});
