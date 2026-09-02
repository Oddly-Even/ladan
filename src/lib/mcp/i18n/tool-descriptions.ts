/**
 * Localized **operator-facing** descriptions for MCP tool kinds.
 *
 * These are distinct from a tool's wire-facing `description` (the engineered
 * English prompt in `TOOL_KIND_METADATA.defaultDescription` / each builder's
 * fallback) — that prompt steers the host LLM's tool selection and MUST stay
 * English (see the i18n "out of scope" rules in CLAUDE.md). What you read here
 * is short, plain chrome shown only in the operator UI (the grant "Verktyg"
 * tab), so an operator sees what a tool does in their own language without
 * reading the model-facing prompt.
 *
 * Parallels `tool-titles.ts`: the operator-UI action looks up the locale-matched
 * entry and substitutes it for display only; the wire path is untouched. When
 * adding a tool kind, add both an `sv` and an `en` entry here (and a title in
 * `tool-titles.ts`).
 */
import type { AppLocale } from "@/i18n/routing";

/** Swedish operator descriptions, keyed by tool kind. Formal-plain, du-form. */
const SV_DESCRIPTIONS: Record<string, string> = {
  search_knowledge:
    "Söker i kunskapsytans innehåll och returnerar de mest relevanta sidorna med källhänvisningar.",
  deep_retrieve:
    "Flerstegssökning för svåra eller breda frågor — hämtar och rangordnar de mest relevanta avsnitten.",
  expand_context:
    "Hämtar de omkringliggande styckena till en sökträff för verifiering och sammanhang.",
  deep_research:
    "Tar fram en strukturerad, källhänvisad rapport genom att dela upp frågan i delfrågor.",
  overview: "Sammanställer en överskådlig sammanfattning av ett ämne från kunskapsytan.",
  grounding:
    "Ger modellen dagens datum och organisationsspecifik kontext i början av en konversation.",
  browse_documents:
    "Bläddrar och filtrerar dokument i kunskapsytan utan att göra en relevanssökning.",
  get_document: "Hämtar ett enskilt dokument i sin helhet med metadata.",
  get_lineage:
    "Spårar ett sökresultat tillbaka till sitt ursprung — dokument, källa, crawl och hämtningshistorik.",
  estimate_cost:
    "Uppskattar kostnaden för ett verktygsanrop utifrån driftsättningens egen användningshistorik.",
  list_recent_changes: "Listar dokument som nyligen lagts till eller ändrats i kunskapsytan.",
  describe_scope:
    "Beskriver för slutanvändaren vad assistenten kan hjälpa till med — kunskapsytor, exempelfrågor och hur aktuellt innehållet är.",
  ingest_collection_file: "Lägger till dokument permanent i kunskapsytan från angivna URL:er.",
  search_eservices: "Söker bland organisationens e-tjänster.",
  search_feeds: "Söker i bevakade flöden, till exempel nyheter och omvärldsbevakning.",
  search_dataportal: "Söker datamängder och API:er direkt på Sveriges dataportal (dataportal.se).",
  get_dataportal_dataset: "Hämtar en datamängds fullständiga metadata från Sveriges dataportal.",
  find_dataportal_organisations:
    "Söker fram utgivarorganisationer på Sveriges dataportal, för filtrering av sökningar.",
  ask_user: "Låter modellen ställa en flervalsfråga till användaren för att få mer information.",
  create_chart:
    "Ritar ett diagram (stapel, linje, cirkel eller punkt) av data som modellen skickar med.",
  ingest_url: "Läser in filer från URL:er i den aktuella sessionen så att de går att fråga om.",
  file_workbench_qa: "Besvarar frågor om uppladdade filer med källhänvisningar.",
  file_workbench_summarize: "Sammanfattar en uppladdad fil i valt format.",
  audio_transcribe: "Startar transkribering av en uppladdad ljudfil (debiteras per minut).",
  audio_get_transcript:
    "Hämtar det färdiga transkriptet för en uppladdad ljudfil — gratis, startar ingen transkribering.",
  audio_transcription_status:
    "Visar transkriberingsstatus för en uppladdad ljudfil — gratis, startar inget.",
  audio_metadata: "Visar teknisk metadata för en uppladdad ljudfil.",
  list_files: "Listar filer som laddats upp i den aktuella sessionen.",
  delete_file: "Tar bort en fil som laddats upp i den aktuella sessionen.",
  file_workbench_inspect_table: "Inspekterar kolumner och exempelrader i en uppladdad tabellfil.",
  file_workbench_query_table: "Kör en SQL-fråga mot en uppladdad tabellfil.",
  file_workbench_assert_table:
    "Verifierar deklarerade invarianter (kontroller) mot en uppladdad tabellfil.",
  list_datasets: "Listar tabellfiler (dataset) som finns i kunskapsytan.",
  inspect_dataset: "Inspekterar kolumner och exempelrader i ett dataset i kunskapsytan.",
  query_dataset: "Kör en SQL-fråga mot ett dataset i kunskapsytan.",
  assert_dataset: "Verifierar deklarerade invarianter (kontroller) mot ett dataset i kunskapsytan.",
  search_docs: "Söker i code-mode-API:t efter tillgängliga funktioner.",
  run_code: "Kör orkestreringskod som anropar flera verktyg i en sandlåda.",
  search_tools: "Söker efter verktyg att aktivera (discovery-läge).",
  load_tools: "Aktiverar valda verktyg (discovery-läge).",
};

/** English operator descriptions, keyed by tool kind. */
const EN_DESCRIPTIONS: Record<string, string> = {
  search_knowledge:
    "Searches the collection's content and returns the most relevant pages with citations.",
  deep_retrieve:
    "Multi-step search for hard or broad questions — retrieves and ranks the most relevant passages.",
  expand_context: "Fetches the chunks surrounding a search hit for verification and context.",
  deep_research: "Produces a structured, cited report by breaking the question into sub-questions.",
  overview: "Builds an at-a-glance summary of a topic from the collection.",
  grounding:
    "Gives the model today's date and organization-specific context at the start of a conversation.",
  browse_documents: "Lists and filters documents in the collection without a relevance search.",
  get_document: "Fetches a single document in full, with metadata.",
  get_lineage:
    "Traces a search hit back to its origin — document, source, crawl, and fetch history.",
  estimate_cost: "Estimates the cost of one tool call from the deployment's own usage history.",
  list_recent_changes: "Lists documents recently added or changed in the collection.",
  describe_scope:
    "Tells the end user what the assistant can help with — knowledge spaces, example questions, and how fresh the content is.",
  ingest_collection_file: "Permanently adds documents to the collection from given URLs.",
  search_eservices: "Searches the organization's e-services.",
  search_feeds: "Searches monitored feeds, such as news and external monitoring.",
  search_dataportal: "Searches datasets and APIs live on Sweden's national data portal.",
  get_dataportal_dataset: "Fetches one dataset's full metadata from Sweden's national data portal.",
  find_dataportal_organisations:
    "Looks up publisher organisations on Sweden's national data portal, for filtering searches.",
  ask_user: "Lets the model ask the user a multiple-choice question to get more information.",
  create_chart: "Renders a chart (bar, line, pie, or scatter) from data the model supplies.",
  ingest_url: "Ingests files from URLs in the current session so they can be asked about.",
  file_workbench_qa: "Answers questions about uploaded files with citations.",
  file_workbench_summarize: "Summarizes an uploaded file in a chosen format.",
  audio_transcribe: "Starts transcription of an uploaded audio file (billed per minute).",
  audio_get_transcript:
    "Fetches the finished transcript of an uploaded audio file — free, starts nothing.",
  audio_transcription_status:
    "Shows the transcription status of an uploaded audio file — free, starts nothing.",
  audio_metadata: "Shows technical metadata for an uploaded audio file.",
  list_files: "Lists files uploaded in the current session.",
  delete_file: "Deletes a file uploaded in the current session.",
  file_workbench_inspect_table: "Inspects the columns and sample rows of an uploaded table file.",
  file_workbench_query_table: "Runs a SQL query against an uploaded table file.",
  file_workbench_assert_table:
    "Verifies declared invariants (checks) against an uploaded table file.",
  list_datasets: "Lists the table files (datasets) available in the collection.",
  inspect_dataset: "Inspects the columns and sample rows of a dataset in the collection.",
  query_dataset: "Runs a SQL query against a dataset in the collection.",
  assert_dataset: "Verifies declared invariants (checks) against a dataset in the collection.",
  search_docs: "Searches the code-mode API for available functions.",
  run_code: "Runs orchestration code that calls several tools in a sandbox.",
  search_tools: "Searches for tools to enable (discovery mode).",
  load_tools: "Loads the selected tools (discovery mode).",
};

/** Every tool kind with an operator-facing description (both locales). */
export const OPERATOR_DESCRIPTION_KINDS: readonly string[] = Object.keys(EN_DESCRIPTIONS);

/**
 * The localized operator-facing description for a tool kind, or `undefined` when
 * the kind has no entry (e.g. the dynamic `management_op` / `openwebui_op`) —
 * callers then fall back to the tool's own (wire) description.
 */
export function operatorToolDescription(kind: string, locale: AppLocale): string | undefined {
  return (locale === "sv" ? SV_DESCRIPTIONS : EN_DESCRIPTIONS)[kind];
}
