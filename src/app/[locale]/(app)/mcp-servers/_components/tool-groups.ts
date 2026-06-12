/**
 * Operator-UI grouping of MCP tool kinds into thematic sections, so the config
 * form can render the toggle list as grouped settings rows instead of one flat
 * wall. Pure display metadata — the template/capability derivation layer knows
 * nothing about groups, and an unmapped (future) kind falls back to "other"
 * rather than breaking the form. Group headings are localized under
 * `McpServers.config.toolGroups.*`.
 */
import type { TemplateToggleForUi } from "@/app/actions/mcp-templates";

/** Display order of the group sections. */
export const TOOL_GROUP_IDS = [
  "search",
  "documents",
  "files",
  "data",
  "audio",
  "interaction",
  "other",
] as const;
export type ToolGroupId = (typeof TOOL_GROUP_IDS)[number];

const KIND_TO_GROUP: Record<string, ToolGroupId> = {
  search_knowledge: "search",
  deep_retrieve: "search",
  overview: "search",
  deep_research: "search",
  search_feeds: "search",
  search_eservices: "search",
  search_dataportal: "search",
  get_dataportal_dataset: "search",
  find_dataportal_organisations: "search",
  browse_documents: "documents",
  get_document: "documents",
  get_lineage: "documents",
  expand_context: "documents",
  list_recent_changes: "documents",
  ingest_url: "files",
  list_files: "files",
  delete_file: "files",
  file_workbench_qa: "files",
  file_workbench_summarize: "files",
  ingest_collection_file: "files",
  list_datasets: "data",
  inspect_dataset: "data",
  query_dataset: "data",
  assert_dataset: "data",
  file_workbench_inspect_table: "data",
  file_workbench_query_table: "data",
  file_workbench_assert_table: "data",
  audio_transcribe: "audio",
  audio_get_transcript: "audio",
  audio_transcription_status: "audio",
  audio_metadata: "audio",
  ask_user: "interaction",
  grounding: "interaction",
  describe_scope: "interaction",
  estimate_cost: "other",
  apps_demo_greeting: "other",
};

export function groupIdForKind(kind: string): ToolGroupId {
  return KIND_TO_GROUP[kind] ?? "other";
}

/** A toggle's group follows its first exposed tool (bundles are thematically uniform). */
export function toggleGroupId(toggle: TemplateToggleForUi): ToolGroupId {
  return groupIdForKind(toggle.tools[0]?.kind ?? "");
}

/**
 * Row title rule: a toggle exposing exactly one tool takes that tool's
 * (locale-resolved) title; a bundle keeps the flag's operator-catalog label.
 * Shared with the wizard's review step so both show the same names.
 */
export function toggleRowTitle(toggle: TemplateToggleForUi, catalogLabel: string): string {
  const only = toggle.tools.length === 1 ? toggle.tools[0] : undefined;
  return only?.title ?? catalogLabel;
}
