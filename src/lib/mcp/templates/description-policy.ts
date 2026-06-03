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
    case "file_workbench_ingest_url":
      return "ingest_urls";
    case "file_workbench_qa":
      return "qa";
    case "file_workbench_summarize":
      return "summarize";
    case "file_workbench_transcribe":
      return "transcribe";
    case "file_workbench_audio_metadata":
      return "audio_metadata";
    case "file_workbench_list_files":
      return "list_files";
    case "file_workbench_delete_file":
      return "delete_file";
    case "file_workbench_inspect_table":
      return "inspect_table";
    case "file_workbench_query_table":
      return "query_table";
    case "grounding":
      return "get_chat_grounding";
    case "apps_demo_greeting":
      return "show_greeting";
    case "search_knowledge":
    case "deep_retrieve":
    case "search_eservices":
    case "ask_user":
      return toolDef.kind;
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
