/**
 * Types for MCP templates. A template is a code-defined recipe that
 * declares (a) the parameters an operator must supply to instantiate it,
 * and (b) a `materialize(params)` function that produces the tool list
 * given resolved parameter values. Operator-managed server instances
 * reference a template by id and carry their parameter values in the DB.
 *
 * Tool definitions returned by `materialize` are kind-discriminated; the
 * runtime translates each into a `ToolDefinition` via the existing
 * tool-registry builders.
 */
import type { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { EndpointFilesProvider } from "@/lib/dcat/files/types";
import type { AuthorityTier } from "@/lib/authority/tiers";

// ---------------------------------------------------------------------------
// Parameter declarations
// ---------------------------------------------------------------------------

export type CollectionListParam = {
  type: "collection_list";
  label: string;
  description?: string;
  required?: boolean;
  minItems?: number;
};

export type CollectionSingleParam = {
  type: "collection_single";
  label: string;
  description?: string;
  required?: boolean;
};

export type SecretParam = {
  type: "secret";
  label: string;
  description?: string;
  required?: boolean;
};

export type StringParam = {
  type: "string";
  label: string;
  description?: string;
  required?: boolean;
  pattern?: string;
  defaultValue?: string;
  /**
   * Operator-UI only: hide this field from the endpoint settings form. Use for a
   * value that is set automatically and shouldn't be hand-edited (e.g.
   * `openwebui-models`' `connection_id`, auto-wired when the server is created
   * from the OpenWebUI integration page). The value is still stored + used.
   */
  hidden?: boolean;
};

export type NumberParam = {
  type: "number";
  label: string;
  description?: string;
  required?: boolean;
  min?: number;
  max?: number;
  defaultValue?: number;
  /**
   * Operator-UI hint: render this number as a segmented choice of these preset
   * values instead of a free input (e.g. a sampling percentage). The value is
   * still just a number validated by `min`/`max` — this only changes the control.
   */
  presets?: number[];
};

export type BooleanParam = {
  type: "boolean";
  label: string;
  description?: string;
  defaultValue?: boolean;
  /**
   * Operator-UI only: when true the toggle is fixed at `defaultValue` and
   * cannot be changed (rendered checked + disabled). Use for a capability a
   * template always exposes but still wants to present uniformly alongside
   * optional ones — e.g. `enable_file_upload` on `file-workbench` (always on)
   * shown the same as the switchable toggle on `knowledge`.
   */
  locked?: boolean;
};

/**
 * Single completion-model pick. Operator gets a dropdown of registered
 * `completion_model` rows; the stored value is the row's UUID. Tools
 * resolve the id at use time via `loadCompletionModel(id)` and then
 * `chatModelForCredential(cred, modelName)`.
 */
export type CompletionModelSingleParam = {
  type: "completion_model_single";
  label: string;
  description?: string;
  required?: boolean;
};

/**
 * Single embedding-model pick. Operator gets a dropdown of registered
 * `embedding_model` rows; the stored value is the row's UUID. Sibling of
 * `completion_model_single` for the embedding side.
 */
export type EmbeddingModelSingleParam = {
  type: "embedding_model_single";
  label: string;
  description?: string;
  required?: boolean;
  /**
   * Names a `collection_list` parameter this embedding model must match. When
   * that collection param has ≥1 value, the model is DERIVED from the
   * collections' shared embedding model (set server-side at save/provision)
   * and the field is hidden from the operator — uploads and collections always
   * share one model, so picking it would be ambiguous. When the collection
   * param is empty, the field renders normally and `required` applies.
   */
  deriveFromCollections?: string;
};

/**
 * Single rerank-model pick. Operator gets a dropdown of registered
 * `rerank_model` rows; the stored value is the row's UUID. Sibling of
 * `completion_model_single` / `embedding_model_single`.
 */
export type RerankModelSingleParam = {
  type: "rerank_model_single";
  label: string;
  description?: string;
  required?: boolean;
};

/**
 * Single transcription-model pick. Operator gets a dropdown of registered
 * `transcription_model` rows; the stored value is the row's UUID. Resolved at
 * audio-ingest time (not at tool-call time) — the audio extractor transcribes
 * with this model. Sibling of `embedding_model_single` / `rerank_model_single`.
 */
export type TranscriptionModelSingleParam = {
  type: "transcription_model_single";
  label: string;
  description?: string;
  required?: boolean;
};

/**
 * Swedish-municipality picker. Stored as the bare muni name string (same
 * shape as `StringParam` on the wire) but rendered as a Combobox backed by
 * the static SKL registry, so operators don't have to type "Sundsvalls
 * kommun" by hand. Used by templates that need a per-server display name
 * tied to a known municipality (e.g. `open-eplatform`).
 */
export type MunicipalityParam = {
  type: "municipality";
  label: string;
  description?: string;
  required?: boolean;
};

export type McpTemplateResourceTag = {
  key: string;
  label: string;
  kind?: "system" | "user";
};

export type McpTemplateSetupResourceTags = {
  collection?: McpTemplateResourceTag[];
  source?: McpTemplateResourceTag[];
  mcpServer?: McpTemplateResourceTag[];
};

export type CollectionSourceTemplateSetup = {
  kind: "collection_source";
  /**
   * Template parameter that receives the resolved collection slug before the
   * MCP server row is inserted. Keeps setup-created data wired through the
   * same `parameterValues` shape as manually configured servers.
   */
  collectionParam: string;
  /**
   * A dedicated collection may be empty or contain only this crawl type.
   * This prevents a specialised tool from silently searching unrelated data.
   */
  requiredCrawlType: "crawl" | "sitemap" | "open_eplatform" | "feed";
  /**
   * Placeholder for the setup form's Source URL field. Defaults to a generic
   * example; templates whose source is a specific shape (e.g. a feed URL)
   * set their own so the field reads sensibly.
   */
  sourceUrlPlaceholder?: string;
  sourceDefaults: {
    depth: number;
    crawlScope: "depth_limited" | "path_prefix";
    indexLinkedFiles: boolean;
    excludeUrlPatterns?: string[];
  };
  readiness: {
    pageType: "e_service" | "web_page" | "file" | "feed_entry";
  };
  /**
   * Tags applied to concrete resources that this setup creates or wires.
   * The provisioning service owns generic tags such as "MCP generated";
   * templates use this for domain/task tags like "Open ePlatform".
   */
  resourceTags?: McpTemplateSetupResourceTags;
};

export type ParameterFormTemplateSetup = {
  kind: "parameter_form";
};

export type McpTemplateSetup = CollectionSourceTemplateSetup | ParameterFormTemplateSetup;

/**
 * Fields shared by every parameter declaration, regardless of `type`.
 */
export type CommonParameterFields = {
  /**
   * Operator-UI only: key of a boolean parameter this field is a dependent of.
   * The parameter form nests this field under that toggle and reveals it only
   * when the toggle is on (so a tool's settings stay visually tied to the
   * toggle that exposes the tool). Purely presentational — `materialize` still
   * decides whether to read the value based on the toggle itself.
   */
  dependsOn?: string;
};

export type McpTemplateParameter = (
  | CollectionListParam
  | CollectionSingleParam
  | SecretParam
  | StringParam
  | NumberParam
  | BooleanParam
  | CompletionModelSingleParam
  | EmbeddingModelSingleParam
  | RerankModelSingleParam
  | TranscriptionModelSingleParam
  | MunicipalityParam
) &
  CommonParameterFields;

// ---------------------------------------------------------------------------
// Tool declarations — what `materialize` returns
// ---------------------------------------------------------------------------

export type ToolDescriptionOverridePolicy = {
  enabled?: boolean;
  helperGeneration?: boolean;
};

export type SearchKnowledgeToolDef = {
  kind: "search_knowledge";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
  /**
   * Opt-in: attach the interactive search-results MCP App (cards). When set,
   * the tool advertises `_meta.ui.resourceUri` and its result carries
   * `structuredContent` the app renders. Default (unset/false) leaves the
   * tool's wire shape unchanged.
   */
  resultUi?: boolean;
  /** Optional rerank_model.id — when set, `precise` mode reranks results. */
  rerankModelId?: string;
  /**
   * Operator-fixed provenance floor (the grant's Biba integrity level, see
   * `src/lib/authority/tiers.ts`). Callers may raise it per query, never lower.
   */
  authorityFloor?: AuthorityTier;
  /** Collapse a tier-spanning result set to its highest tier present. */
  noMix?: boolean;
  /**
   * Operator-pinned content-tag slice (ANY-of vocabulary keys). Stamped by the
   * materialize/runtime layers from the grant's knowledge axis; callers can
   * only narrow within it.
   */
  tags?: string[];
};

/**
 * session-file plumbing (shared by file-workbench, audio, and any file-intake
 * template): fetch a file from a (signed) URL and index it. The host's
 * chat backend uploads the user-attached file to its own storage, mints a
 * signed URL, and tells the LLM the URL. The LLM calls this tool with the
 * URL; our server downloads, validates, persists, and queues ingest. Bytes
 * never traverse MCP wire — only the URL string does.
 */
export type FileWorkbenchIngestUrlToolDef = {
  kind: "ingest_url";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** When true, session ID is not required and files are stored host-scoped. */
  skipSessionCheck?: boolean;
  /**
   * Resolved upload-pipeline config carried on the intake tool def. The ingest
   * tool *builder* ignores these (it only needs name/desc/skipSessionCheck) —
   * they exist so the upload path (`POST /api/mcp/{slug}/files`) can read the
   * embedding/transcription model + TTL + cap off the server's materialized
   * intake tool instead of guessing parameter names. This is the single source
   * of truth that makes "accepts file uploads" a derive-from-tools capability:
   * any template that emits this kind must populate `embeddingModelId`.
   */
  embeddingModelId?: string;
  /** Set only for audio intake; its presence is what lets the server accept audio. */
  transcriptionModelId?: string;
  /** Hours an uploaded file lives before cleanup (session-scoped uploads). */
  fileTtlHours?: number;
  /** Soft per-session file cap; the upload endpoint returns 429 when reached. */
  maxFilesPerSession?: number;
};

/**
 * Multi-hop "thick" retrieval over a set of Collections. Runs a server-side
 * retrieve → grade → refine loop and returns ranked grounded chunks (same
 * wire shape as search_knowledge). See `tools/deep-retrieve.ts`.
 */
export type DeepRetrieveToolDef = {
  kind: "deep_retrieve";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
  /** completion_model.id used as the relevance judge inside the loop. */
  completionModelId: string;
  /** Max retrieval rounds. Omit to use the tool's default. */
  maxHops?: number;
  /** Optional rerank_model.id — when set, the final candidate pool is reranked. */
  rerankModelId?: string;
  /**
   * Operator-pinned content-tag slice (ANY-of vocabulary keys). Stamped by the
   * materialize/runtime layers from the grant's knowledge axis; callers can
   * only narrow within it.
   */
  tags?: string[];
};

/**
 * overview: corpus-level synthesis ("lägesbild") across many sources. Runs a
 * server-side broad-retrieve → per-source map → grounded-reduce graph and
 * returns a cited prose answer (not passages). See `tools/overview.ts`.
 */
export type OverviewToolDef = {
  kind: "overview";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
  /** completion_model.id used for the per-source map + the synthesis reduce. */
  completionModelId: string;
  /** Optional rerank_model.id — when set, the retrieved pool is reranked before synthesis. */
  rerankModelId?: string;
  /** Optional completion_model.id — when set, the answer is scored for groundedness. */
  groundednessModelId?: string;
  /** Fraction of answers to score for groundedness, 0..1 (default 1). */
  groundednessSampleRate?: number;
  /**
   * Operator-pinned content-tag slice (ANY-of vocabulary keys). Stamped by the
   * materialize/runtime layers from the grant's knowledge axis; callers can
   * only narrow within it.
   */
  tags?: string[];
  /**
   * Opt-in: attach this tool's MCP App result UI. When set, the tool
   * advertises `_meta.ui.resourceUri`. The result's text and
   * `structuredContent` are unaffected — only the app advertisement is gated.
   */
  resultUi?: boolean;
};

/**
 * deep_research: the deepest retrieval strategy — plan sub-questions → run a
 * deep_retrieve loop per sub-question → synthesize a cited, sectioned report.
 * Returns finished prose with [n] citations (not passages). See
 * `tools/deep-research.ts`.
 */
export type DeepResearchToolDef = {
  kind: "deep_research";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
  /** completion_model.id used for planning, each inner deep_retrieve judge, and synthesis. */
  completionModelId: string;
  /** Optional completion_model.id — when set, the report is scored for groundedness. */
  groundednessModelId?: string;
  /** Fraction of reports to score for groundedness, 0..1 (default 1). */
  groundednessSampleRate?: number;
  /**
   * Operator-pinned content-tag slice (ANY-of vocabulary keys). Stamped by the
   * materialize/runtime layers from the grant's knowledge axis; callers can
   * only narrow within it.
   */
  tags?: string[];
  /**
   * Opt-in: attach this tool's MCP App result UI. When set, the tool
   * advertises `_meta.ui.resourceUri`. The result's text and
   * `structuredContent` are unaffected — only the app advertisement is gated.
   */
  resultUi?: boolean;
};

/**
 * file-workbench: ask a question against uploaded files + pinned collections.
 * Backed by a LangGraph state machine (embed → retrieve → synthesize).
 */
export type FileWorkbenchQaToolDef = {
  kind: "file_workbench_qa";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection ids the materialize step resolved from the template's pinned_collections slugs. */
  pinnedCollectionIds: string[];
  embeddingModelId: string;
  /** completion_model.id — resolved at call time to (provider credential, model name). */
  completionModelId: string;
  /** Optional completion_model.id — when set, the answer is scored for groundedness. */
  groundednessModelId?: string;
  /** Fraction of answers to score for groundedness, 0..1 (default 1). */
  groundednessSampleRate?: number;
  /** When true, session ID is not required and files are scoped to the server (host-scoped only). */
  skipSessionCheck?: boolean;
  /**
   * Opt-in: attach this tool's MCP App result UI. When set, the tool
   * advertises `_meta.ui.resourceUri`. The result's text and
   * `structuredContent` are unaffected — only the app advertisement is gated.
   */
  resultUi?: boolean;
};

/**
 * file-workbench: summarize a single file via map-reduce. Backed by a
 * LangGraph state machine (loadChunks → mapSummarize → reduceSummarize).
 */
export type FileWorkbenchSummarizeToolDef = {
  kind: "file_workbench_summarize";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** completion_model.id — resolved at call time. */
  completionModelId: string;
  /** When true, session ID is not required and files are scoped to the server (host-scoped only). */
  skipSessionCheck?: boolean;
};

/**
 * audio: start transcription of an uploaded audio file — enqueues the billed
 * transcribe-audio job and returns a cost quote; never returns the transcript
 * (that is `audio_get_transcript`'s job). See `tools/audio/transcribe.ts`.
 */
export type AudioTranscribeToolDef = {
  kind: "audio_transcribe";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** When true, operates on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
};

/**
 * audio: free read of the finished transcript (inline [mm:ss] text, SRT, or
 * WebVTT + structured per-segment timings). `wait` long-polls a running
 * transcription, bounded by the audio's length. Never starts a job. See
 * `tools/audio/get-transcript.ts`.
 */
export type AudioGetTranscriptToolDef = {
  kind: "audio_get_transcript";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** When true, operates on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
};

/**
 * audio: free read of an audio file's transcription state
 * (not_started / transcribing / ready / failed + the cost estimate). The poll
 * companion to transcribe. See `tools/audio/transcription-status.ts`.
 */
export type AudioTranscriptionStatusToolDef = {
  kind: "audio_transcription_status";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** When true, operates on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
};

/**
 * audio: return technical + tag metadata for an uploaded audio file
 * (duration, codec, bitrate, sample rate, channels, container, tags) probed
 * from the file at ingest. Reads the stored `audio_metadata` — no transcript.
 * See `tools/audio/audio-metadata.ts`.
 */
export type AudioMetadataToolDef = {
  kind: "audio_metadata";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** When true, operates on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
};

/** session-file plumbing: list the calling session's uploaded files. */
export type FileWorkbenchListFilesToolDef = {
  kind: "list_files";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** When true, lists all host-scoped files for the server (no session filter). */
  skipSessionCheck?: boolean;
};

/** session-file plumbing: delete a single file from the calling session. */
export type FileWorkbenchDeleteFileToolDef = {
  kind: "delete_file";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** When true, operates on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
};

/**
 * file-workbench: inspect a tabular (csv/xlsx) file — returns the cached
 * schema, row count, and a sample of rows. Pure metadata read; no DuckDB
 * roundtrip. Sibling of `query_table` for the SQL-backed tabular path.
 */
export type FileWorkbenchInspectTableToolDef = {
  kind: "file_workbench_inspect_table";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** When true, operates on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
  /**
   * Opt-in: attach the interactive tabular-results MCP App (grid). When set,
   * the tool advertises `_meta.ui.resourceUri`. The result's text and
   * `structuredContent` are unaffected — only the app advertisement is gated.
   */
  resultUi?: boolean;
};

/**
 * file-workbench: run a SQL query against a tabular (csv/xlsx) file. The
 * file is exposed as the alias `t`; results capped at 500 rows and the
 * DuckDB statement timeout caps compute.
 */
export type FileWorkbenchQueryTableToolDef = {
  kind: "file_workbench_query_table";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** When true, operates on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
  /**
   * Opt-in: attach the interactive tabular-results MCP App (grid). When set,
   * the tool advertises `_meta.ui.resourceUri`. The result's text and
   * `structuredContent` are unaffected — only the app advertisement is gated.
   */
  resultUi?: boolean;
};

/**
 * file-workbench: verify declared invariants over a tabular (csv/xlsx) file —
 * each check is a SELECT whose first cell must be boolean true. Runs in the
 * same hardened DuckDB sandbox as query_table. See
 * `tools/file-workbench/assert-table.ts`.
 */
export type FileWorkbenchAssertTableToolDef = {
  kind: "file_workbench_assert_table";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** When true, operates on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
  /**
   * Opt-in: attach the interactive tabular-results MCP App (grid). When set,
   * the tool advertises `_meta.ui.resourceUri`. The result's text and
   * `structuredContent` are unaffected — only the app advertisement is gated.
   */
  resultUi?: boolean;
};

/**
 * list_datasets: discovery for the collection-scoped tabular tools — lists
 * the tabular (csv/xlsx) files across a set of Collections with sheet/row/
 * column counts. Tabular files never appear in search/browse (no chunks),
 * so this is how the LLM finds them. See `tools/collection-tables/`.
 */
export type ListDatasetsToolDef = {
  kind: "list_datasets";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
};

/**
 * inspect_dataset: schema + sample rows for a tabular (csv/xlsx) file in a
 * Collection. Collection-scoped mirror of `file_workbench_inspect_table`.
 */
export type InspectDatasetToolDef = {
  kind: "inspect_dataset";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
  /**
   * Opt-in: attach the interactive tabular-results MCP App (grid). When set,
   * the tool advertises `_meta.ui.resourceUri`. The result's text and
   * `structuredContent` are unaffected — only the app advertisement is gated.
   */
  resultUi?: boolean;
};

/**
 * query_dataset: DuckDB SQL over a tabular (csv/xlsx) file in a Collection.
 * Collection-scoped mirror of `file_workbench_query_table` — same hardened
 * DuckDB sandbox, different authorization.
 */
export type QueryDatasetToolDef = {
  kind: "query_dataset";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
  /**
   * Opt-in: attach the interactive tabular-results MCP App (grid). When set,
   * the tool advertises `_meta.ui.resourceUri`. The result's text and
   * `structuredContent` are unaffected — only the app advertisement is gated.
   */
  resultUi?: boolean;
};

/**
 * assert_dataset: declared-invariant verification over a tabular (csv/xlsx)
 * file in a Collection. Collection-scoped mirror of
 * `file_workbench_assert_table`.
 */
export type AssertDatasetToolDef = {
  kind: "assert_dataset";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
  /**
   * Opt-in: attach the interactive tabular-results MCP App (grid). When set,
   * the tool advertises `_meta.ui.resourceUri`. The result's text and
   * `structuredContent` are unaffected — only the app advertisement is gated.
   */
  resultUi?: boolean;
};

/**
 * grounding: returns today's date plus operator-configured org context
 * (organizationName, language, timezone, optional extraContext). One tool,
 * no arguments, no I/O — pure function of clock + config. The four config
 * fields are populated by `materialize(params)` from the template's
 * parameter values; the tool itself is a single text block on the wire.
 */
export type GroundingToolDef = {
  kind: "grounding";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  organizationName: string;
  language: string;
  timezone: string;
  extraContext?: string;
};

/**
 * Domain-specific search over an Open ePlatform / Nordic Peak collection.
 * Returns structured per-service records (name, category, login flag, URL)
 * rather than raw text chunks — see `tools/search-eservices.ts`.
 */
export type SearchEservicesToolDef = {
  kind: "search_eservices";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
};

/**
 * Live search against Sveriges dataportal's EntryStore registry (or another
 * base URL). External-API tool — no collections. See `tools/dataportal.ts`.
 */
export type SearchDataportalToolDef = {
  kind: "search_dataportal";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  baseUrl?: string;
  /** Pins every search to one publisher (e.g. the operator's own kommun). */
  publisherUri?: string;
  /**
   * Opt-in: attach the interactive dataportal-browser MCP App (facets +
   * pagination). When set, the tool advertises `_meta.ui.resourceUri`. The
   * result's text and `structuredContent` are unaffected.
   */
  resultUi?: boolean;
};

/**
 * Fetch one dataportal entry's DCAT export rendered as markdown.
 * External-API tool — no collections. See `tools/dataportal.ts`.
 */
export type GetDataportalDatasetToolDef = {
  kind: "get_dataportal_dataset";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  baseUrl?: string;
};

/**
 * Publisher-organisation lookup (name → publisher URI + dataset count) for
 * `search_dataportal`'s publishers filter. External-API tool — no collections.
 * See `tools/dataportal.ts`.
 */
export type FindDataportalOrganisationsToolDef = {
  kind: "find_dataportal_organisations";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  baseUrl?: string;
};

/**
 * list_recent_changes: the omvärldsbevakning "what's new" feed. A metadata
 * listing of recently added / changed documents across a set of Collections,
 * ordered by observed-change time — not a vector search. See
 * `tools/list-recent-changes.ts`.
 */
export type ListRecentChangesToolDef = {
  kind: "list_recent_changes";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
};

/**
 * describe_scope: the assistant's self-description ("what can you help
 * with?"). Per reachable Collection: the operator-authored audience
 * description + example questions plus derived stats (document count,
 * content-type mix, freshness). A metadata listing, not a vector search.
 * Always-on / un-bundled — it only describes Collections the caller can
 * already search. See `tools/describe-scope.ts`.
 */
export type DescribeScopeToolDef = {
  kind: "describe_scope";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
  /**
   * Opt-in: attach this tool's MCP App result UI. When set, the tool
   * advertises `_meta.ui.resourceUri`. The result's text and
   * `structuredContent` are unaffected — only the app advertisement is gated.
   */
  resultUi?: boolean;
};

/**
 * browse_documents: metadata enumeration + navigation over a set of Collections.
 * Lists / counts / pages documents by full-text term, title substring, date
 * range, and type — SQL over `source_document`, not a vector search. See
 * `tools/browse-documents.ts`.
 */
export type BrowseDocumentsToolDef = {
  kind: "browse_documents";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
  /**
   * Operator-pinned content-tag slice (ANY-of vocabulary keys). Stamped by the
   * materialize/runtime layers from the grant's knowledge axis; callers can
   * only narrow within it.
   */
  tags?: string[];
};

/**
 * get_document: fetch one document's full text by exact id or URL, scoped to a
 * set of Collections. The companion read tool for browse_documents. See
 * `tools/get-document.ts`.
 */
export type GetDocumentToolDef = {
  kind: "get_document";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
};

/**
 * get_lineage: trace a chunk / document / URL back to its provenance chain —
 * owning document, collection, data source, crawl source, last crawl run, and
 * per-URL fetch history. Exact lookup, no model. See `tools/get-lineage.ts`.
 */
export type GetLineageToolDef = {
  kind: "get_lineage";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
  /**
   * Opt-in: attach this tool's MCP App result UI. When set, the tool
   * advertises `_meta.ui.resourceUri`. The result's text and
   * `structuredContent` are unaffected — only the app advertisement is gated.
   */
  resultUi?: boolean;
};

/**
 * ingest_collection_file (`ingest_documents`): durably add files (by signed URL)
 * to a Collection so they become searchable knowledge. The clamped `collections`
 * set is the ingest ceiling — on a per-collection grant it narrows to one. See
 * `tools/ingest-documents.ts`.
 */
export type IngestDocumentsToolDef = {
  kind: "ingest_collection_file";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
};

/**
 * expand_context: resolve a search hit (by chunk id or citation URI) to its
 * neighboring chunks in the same document, in document order — verification +
 * surrounding context without re-searching. Exact lookup, no model. See
 * `tools/expand-context.ts`.
 */
export type ExpandContextToolDef = {
  kind: "expand_context";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
};

/**
 * search_feeds: structured, date-aware search over a Collection's RSS/Atom
 * feed entries — see `tools/search-feeds.ts`.
 */
export type SearchFeedsToolDef = {
  kind: "search_feeds";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
};

/**
 * ask_user: a model-driven elicitation primitive. The calling model passes a
 * question + options as tool input; the tool renders them as an interactive
 * `ui://knowledge/ask_user` card and returns the user's pick. No backend
 * dependencies (no collections, models, or storage) — see `tools/ask_user.ts`.
 */
export type AskUserToolDef = {
  kind: "ask_user";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
};

/**
 * create_chart: render a chart from data the CALLING MODEL supplies (labels +
 * series as tool input). Pure like `ask_user` — no collections, models, or
 * storage. Only meaningful on MCP Apps hosts, so surfaces emit it only when
 * the `resultUi` policy is on. See `tools/create-chart.ts`.
 */
export type CreateChartToolDef = {
  kind: "create_chart";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
};

/**
 * estimate_cost: dry-run price tag for one retrieval/synthesis tool call,
 * computed from the deployment's `usage_event` history. No collections, no
 * model — a read-only introspection tool. See `tools/estimate-cost.ts`.
 */
export type EstimateCostToolDef = {
  kind: "estimate_cost";
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
};

/**
 * management_op: one focused operator-management tool (create/list/update/
 * delete a collection, MCP server, API key, model, user, …). The `op` field
 * is the registry key in `src/lib/mcp/tools/management/registry.ts`, which
 * carries the tool's input schema + handler. The management template emits one
 * of these per registry entry. See `tools/management/build.ts`.
 */
export type ManagementToolDef = {
  kind: "management_op";
  /** Registry key (operation name); also the default wire tool name. */
  op: string;
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
};

/**
 * openwebui_op: one OpenWebUI admin operation (models, prompts, assistant, or
 * banner). The `op` field is the registry key in `src/lib/openwebui/ops.ts`; the
 * `openwebui-models` template emits one of these per registry entry, carrying the
 * `openwebui_connection` id whose base URL + admin token the op calls at runtime.
 * See `tools/openwebui/build.ts`.
 */
export type OpenWebUiOpToolDef = {
  kind: "openwebui_op";
  /** Registry key (op name); also the default wire tool name. */
  op: string;
  name?: string;
  title?: string;
  description?: string;
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** `openwebui_connection.id` resolved from the template's `connection_id` param. */
  connectionId: string;
};

export type TemplateToolDef =
  | SearchKnowledgeToolDef
  | DeepRetrieveToolDef
  | OverviewToolDef
  | DeepResearchToolDef
  | AskUserToolDef
  | CreateChartToolDef
  | FileWorkbenchIngestUrlToolDef
  | FileWorkbenchQaToolDef
  | FileWorkbenchSummarizeToolDef
  | AudioTranscribeToolDef
  | AudioGetTranscriptToolDef
  | AudioTranscriptionStatusToolDef
  | AudioMetadataToolDef
  | FileWorkbenchListFilesToolDef
  | FileWorkbenchDeleteFileToolDef
  | FileWorkbenchInspectTableToolDef
  | FileWorkbenchQueryTableToolDef
  | FileWorkbenchAssertTableToolDef
  | ListDatasetsToolDef
  | InspectDatasetToolDef
  | QueryDatasetToolDef
  | AssertDatasetToolDef
  | GroundingToolDef
  | SearchEservicesToolDef
  | SearchFeedsToolDef
  | SearchDataportalToolDef
  | GetDataportalDatasetToolDef
  | FindDataportalOrganisationsToolDef
  | ListRecentChangesToolDef
  | DescribeScopeToolDef
  | BrowseDocumentsToolDef
  | GetDocumentToolDef
  | GetLineageToolDef
  | EstimateCostToolDef
  | IngestDocumentsToolDef
  | ExpandContextToolDef
  | ManagementToolDef
  | OpenWebUiOpToolDef;

// ---------------------------------------------------------------------------
// Template definition
// ---------------------------------------------------------------------------

export type McpTemplate = {
  id: string;
  name: string;
  description: string;
  /**
   * Tags applied to MCP server rows created from this template. These are
   * operator-facing resource tags, not LLM-facing tool descriptions.
   */
  tags?: McpTemplateResourceTag[];
  /**
   * Hide this template from the generic "create MCP server from template"
   * gallery. Used by integration templates (e.g. `openwebui-models`) that are
   * provisioned from their own dedicated admin surface and aren't relevant to
   * operators who don't use that integration. Such servers still work fully
   * once created — this only affects discovery in the gallery.
   */
  hidden?: boolean;
  parameters: Record<string, McpTemplateParameter>;
  /**
   * Optional operator-provisioning contract. Templates that require backing
   * data can declare the generic setup shape here; the wizard/action executes
   * the setup without hardcoding a template id in the provisioning service.
   */
  setup?: McpTemplateSetup;
  /**
   * Progressive tool discovery (`search_tools` / `load_tools`) settings,
   * read by `resolveExposureSettings`. `enabled: true` makes discovery the
   * no-param default for the template's servers (management, whose ~170 ops
   * would flood `tools/list`). `pinned` tools stay visible without
   * `load_tools` whenever discovery is ACTIVE — including when a client
   * requests `?tools=discovery` on an `enabled: false` template (knowledge
   * pins its primary tools this way).
   */
  discoveryConfig?: { enabled: boolean; pinned: string[] };
  /**
   * Pure function — called at every /mcp/{slug} request with resolved
   * parameter values. Must be cheap (no I/O); the runtime caches `collections`
   * slug → id resolution outside the template.
   */
  materialize(params: Record<string, unknown>): TemplateToolDef[];
  /**
   * Optional virtual filesystem this endpoint exposes (the unified "files
   * interface"). Projected by the DCAT producer routes (`/dcat/{slug}/…`) as
   * a catalog of datasets + downloadable distributions; later also as MCP
   * resources. Unlike `materialize`, MAY do I/O.
   */
  files?: EndpointFilesProvider;
};

// ---------------------------------------------------------------------------
// Custom-handler context (placeholder for v2 — kept here so handler types
// can be referenced once the `custom` tool kind lands)
// ---------------------------------------------------------------------------

/**
 * MCP tool-call response. Re-exports the SDK's spec-conformant type so
 * adding spec-defined content blocks (resource, audio, resource_link, …)
 * requires no local subset edits. Ladan tool builders emit
 * `type: "resource"` blocks for citation payloads; the local subset that
 * preceded this re-export only supported text + image and was not actually
 * enforced at `server.registerTool` callsites.
 */
export type McpToolResult = CallToolResult;

/**
 * Per-session context handed to tool builders at registration time. The
 * McpServer is bound to one session for its lifetime — created during the
 * MCP `initialize` request, reused for every subsequent tool call.
 *
 * `sessionId` is NOT in this type. The MCP protocol's session is exposed
 * to tool callbacks through `RequestHandlerExtra.sessionId` per call —
 * tools read it from there. Build-time ctx carries only the
 * non-per-call fields.
 *
 * `caller` is the authenticated end-user when the inbound request is on
 * an oauth-mode MCP server; `null` for static_bearer servers (no caller
 * identity available). For oauth-mode servers the route handler routes
 * every request through the stateless reconstitute path so each call
 * sees its own `caller` — hot-session caching is bypassed there.
 */
import type { CallerIdentity } from "@/lib/auth/oauth/types";
import type { ToolCallerActor } from "@/lib/auth/authz-context";
import type { AppLocale } from "@/i18n/routing";

export type ToolContext = {
  mcpServerId: string;
  mcpServerSlug: string;
  publicBaseUrl: string;
  caller: CallerIdentity | null;
  /**
   * Deployment default locale for tool *titles*. The dispatch layer
   * (`materializeServerTools` / the freeform tool-registry path) resolves each
   * tool's localized default title from this via `defaultToolTitle`; when
   * absent it falls back to `MCP_DEFAULT_LOCALE`. The `/mcp/{slug}` route and
   * the playground set it explicitly from config. An explicitly-set title still
   * wins. Does not affect descriptions or the operator-UI language.
   */
  locale?: AppLocale;
  /**
   * The acting principal, for tools that perform privileged operations (the
   * management server). Populated by the `/mcp/{slug}` route from the bearer/
   * OAuth handshake and by the in-process playground from the operator session;
   * `null`/absent for `none`-auth servers and most read-only retrieval servers.
   * Management tools build an `AuthzContext` from it via `authzFromActor`.
   */
  actor?: ToolCallerActor | null;
  /**
   * The connected client declared the MCP `elicitation` capability AND this
   * session's transport can carry a server→client roundtrip mid-tool-call.
   * True for the SSE-mode hot session (set by the route from the `initialize`
   * payload) and the in-memory playground; false for HTTP JSON-response mode
   * and the OAuth stateless-reconstitute path. Tools that can elicit (e.g.
   * `ask_user`) gate on this before sending an `elicitation/create`.
   */
  supportsElicitation?: boolean;
  /**
   * The authenticating grant (`api_key.id`) for serving-cost attribution. Set
   * by the `/mcp/{slug}` route from the resolved key; null for `none`-auth
   * servers and operator surfaces (playground). Tools that record LLM usage
   * stamp it on the `attribution` so spend is sliceable by grant.
   */
  apiKeyId?: string | null;
  /**
   * Strict human-in-the-loop mode for privileged operator surfaces (the admin
   * chat against the management server). When true, EVERY non-read-only
   * management op requires an operator confirmation elicitation, and a
   * model-supplied `confirm: true` is ignored whenever elicitation is
   * available — the human always clicks. Opt-in per connection; never set for
   * the wire, the per-tool Test dialog, or grant-scoped playground runs.
   */
  confirmMutations?: boolean;
};

// Helper export for templates that need Zod types inline
export type ZodShape = Record<string, z.ZodTypeAny>;
