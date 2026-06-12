import type { TemplateToolDef } from "./types";
import { parseToolOverrides, type McpToolOverrides } from "@/lib/mcp/tool-overrides";
import type { McpTemplate } from "./types";

export type ResolvedToolDescriptionOverridePolicy = {
  enabled: boolean;
  helperGeneration: boolean;
};

export function resolveToolDescriptionOverridePolicy(
  toolDef: TemplateToolDef | null | undefined,
): ResolvedToolDescriptionOverridePolicy {
  return {
    enabled: toolDef?.descriptionOverride?.enabled ?? false,
    helperGeneration: toolDef?.descriptionOverride?.helperGeneration ?? false,
  };
}

export function toolNameForTemplateTool(toolDef: Pick<TemplateToolDef, "kind" | "name">): string {
  if (toolDef.name) return toolDef.name;
  switch (toolDef.kind) {
    case "ingest_url":
      return "ingest_urls";
    case "file_workbench_qa":
      return "qa";
    case "file_workbench_summarize":
      return "summarize";
    case "audio_transcribe":
      return "transcribe";
    case "audio_get_transcript":
      return "get_transcript";
    case "audio_transcription_status":
      return "transcription_status";
    case "audio_metadata":
      return "audio_metadata";
    case "list_files":
      return "list_files";
    case "delete_file":
      return "delete_file";
    case "file_workbench_inspect_table":
      return "inspect_table";
    case "file_workbench_query_table":
      return "query_table";
    case "file_workbench_assert_table":
      return "assert_table";
    case "deep_research":
      return "research";
    case "ingest_collection_file":
      return "ingest_documents";
    case "grounding":
      return "get_chat_grounding";
    case "describe_scope":
      return "what_i_can_help_with";
    case "apps_demo_greeting":
      return "show_greeting";
    case "management_op":
    case "openwebui_op":
      // These defs always set `name` (the early return above handles them);
      // fall back to the kind so the switch stays total.
      return toolDef.kind;
    case "search_knowledge":
    case "deep_retrieve":
    case "overview":
    case "search_eservices":
    case "search_feeds":
    case "search_dataportal":
    case "get_dataportal_dataset":
    case "find_dataportal_organisations":
    case "list_recent_changes":
    case "browse_documents":
    case "get_document":
    case "get_lineage":
    case "estimate_cost":
    case "expand_context":
    case "ask_user":
    case "list_datasets":
    case "inspect_dataset":
    case "query_dataset":
    case "assert_dataset":
      return toolDef.kind;
  }
}

/**
 * Assert a template's materialized tool names are unique for the given
 * parameters. Template-materialized tools (unlike freeform `mcp_server_tool`
 * rows) had no uniqueness guard — and now that file
 * intake is a reusable bundle any template can opt into, a template could emit
 * two `ingest_urls` / `qa`. Run at provision + save so the collision surfaces
 * before it reaches a live `/mcp/{slug}`. Cheap + pure (no config-schema parse).
 */
export function assertUniqueTemplateToolNames(
  template: McpTemplate,
  parameterValues: Record<string, unknown>,
): void {
  const seen = new Set<string>();
  for (const def of template.materialize(parameterValues)) {
    const name = toolNameForTemplateTool(def);
    if (seen.has(name)) {
      throw new Error(
        `template ${template.id} produces duplicate tool name "${name}" for the given parameters`,
      );
    }
    seen.add(name);
  }
}

export function validateToolDescriptionOverridesForTemplate(
  template: McpTemplate,
  parameterValues: Record<string, unknown>,
  overrides: unknown,
): McpToolOverrides {
  const parsed = parseToolOverrides(overrides);
  const toolsByName = new Map(
    template.materialize(parameterValues).map((toolDef) => [
      toolNameForTemplateTool(toolDef),
      {
        toolDef,
        policy: resolveToolDescriptionOverridePolicy(toolDef),
      },
    ]),
  );
  const validated: McpToolOverrides = {};

  for (const [toolName, override] of Object.entries(parsed)) {
    const description = override.description?.trim();
    if (!description) continue;
    const target = toolsByName.get(toolName);
    if (!target) throw new Error(`unknown template tool override: ${toolName}`);
    if (!target.policy.enabled) {
      throw new Error(`tool description overrides are disabled for ${toolName}`);
    }
    validated[toolName] = { ...override, description };
  }

  return validated;
}
