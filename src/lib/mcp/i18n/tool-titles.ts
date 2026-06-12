/**
 * Localized default *titles* for MCP tool kinds.
 *
 * A tool's `title` is the human-readable display label a host/LLM sees (distinct
 * from the machine `name`). These are deliberately NOT in the next-intl operator-UI
 * catalogs (sv.json/en.json) — they are LLM/host-facing, not operator chrome (see
 * the i18n "out of scope" rules in CLAUDE.md). The deployment picks one locale via
 * `MCP_DEFAULT_LOCALE`; `materializeServerTools` / the freeform tool-registry path
 * resolve the localized default here and pass it down as the tool's `title`. An
 * explicitly-set title (template- or operator-provided) always wins over this.
 *
 * Scope is titles only — descriptions stay English (the primary tool-selection
 * signal the LLM reads; English is fine and avoids maintaining long Swedish copies).
 *
 * English titles are sourced from `TOOL_KIND_METADATA.defaultTitle` (single source)
 * plus `EN_TITLES_EXTRA` for the kinds without a metadata entry, so they stay equal
 * to each builder's shipped fallback. When adding a tool kind, add its `sv` title
 * here (and an `en` entry to TOOL_KIND_METADATA or EN_TITLES_EXTRA).
 */
import type { AppLocale } from "@/i18n/routing";
import { TOOL_KIND_METADATA } from "@/lib/mcp/tools/tool-metadata";

/** Swedish titles, keyed by tool kind (the `TemplateToolDef.kind` discriminant). */
const SV_TITLES: Record<string, string> = {
  search_knowledge: "Sök i kunskapsbanken",
  deep_retrieve: "Fördjupad sökning",
  overview: "Ämnesöversikt",
  deep_research: "Djupresearch",
  grounding: "Hämta chattkontext",
  search_eservices: "Sök e-tjänster",
  search_feeds: "Sök i flöden",
  search_dataportal: "Sök på Sveriges dataportal",
  get_dataportal_dataset: "Hämta datamängd från Sveriges dataportal",
  find_dataportal_organisations: "Hitta organisationer på Sveriges dataportal",
  ask_user: "Fråga användaren om mer information",
  apps_demo_greeting: "Hälsningskort (MCP App-demo)",
  get_document: "Hämta dokument",
  get_lineage: "Spåra ursprung",
  estimate_cost: "Uppskatta verktygskostnad",
  expand_context: "Utöka sammanhang",
  browse_documents: "Bläddra bland dokument",
  list_recent_changes: "Senaste ändringar",
  describe_scope: "Vad kan du hjälpa till med?",
  ingest_collection_file: "Lägg till dokument i kunskapsbanken",
  ingest_url: "Läs in filer från URL:er",
  file_workbench_qa: "Fråga om dokument",
  file_workbench_summarize: "Sammanfatta ett dokument",
  audio_transcribe: "Transkribera ljud",
  audio_get_transcript: "Hämta transkript",
  audio_transcription_status: "Transkriberingsstatus",
  audio_metadata: "Ljudmetadata",
  list_files: "Lista uppladdade filer",
  delete_file: "Ta bort en fil",
  file_workbench_inspect_table: "Inspektera tabellschema",
  file_workbench_query_table: "Fråga tabell med SQL",
  file_workbench_assert_table: "Verifiera tabellinvarianter",
  list_datasets: "Lista dataset",
  inspect_dataset: "Inspektera datasetschema",
  query_dataset: "Fråga dataset med SQL",
  assert_dataset: "Verifiera datasetinvarianter",
  // Code-mode / discovery meta-tools (registered directly, outside the materialize dispatch —
  // see code-mode.ts / discovery.ts, which read these via defaultToolTitle).
  search_docs: "Sök i code-mode-API:t",
  run_code: "Kör orkestreringskod",
  search_tools: "Sök verktyg",
  load_tools: "Ladda verktyg",
};

/**
 * English titles for kinds that have no `TOOL_KIND_METADATA` entry (their builders
 * carry the default inline). Keep in sync with those builders' fallbacks:
 * ask-user.ts / apps-demo.ts `DEFAULT_TITLE`, get-document.ts / browse-documents.ts /
 * list-recent-changes.ts / ingest-documents.ts. `search_eservices` / `search_feeds` previously fell back to
 * the bare wire name when their template set no title — they now get a proper label.
 */
const EN_TITLES_EXTRA: Record<string, string> = {
  ask_user: "Ask the user a multiple-choice question",
  apps_demo_greeting: "Greeting card (MCP App demo)",
  get_document: "Get document",
  browse_documents: "Browse documents",
  list_recent_changes: "Recent changes",
  describe_scope: "What I can help with",
  ingest_collection_file: "Add documents to the knowledge base",
  overview: "Topic overview",
  search_eservices: "Search e-services",
  search_feeds: "Search feeds",
  search_dataportal: "Search Sveriges dataportal",
  get_dataportal_dataset: "Get dataset from Sveriges dataportal",
  find_dataportal_organisations: "Find organisations on Sveriges dataportal",
  // Code-mode / discovery meta-tools — keep in sync with code-mode.ts / discovery.ts fallbacks.
  search_docs: "Search the code-mode API",
  run_code: "Run orchestration code",
  search_tools: "Search tools",
  load_tools: "Load tools",
};

/**
 * The localized default title for a tool kind, or `undefined` when the kind has no
 * catalog entry (e.g. the dynamic `management_op`) — callers then fall back to the
 * builder's own default.
 */
export function defaultToolTitle(kind: string, locale: AppLocale): string | undefined {
  if (locale === "sv") return SV_TITLES[kind];
  return TOOL_KIND_METADATA[kind]?.defaultTitle ?? EN_TITLES_EXTRA[kind];
}
