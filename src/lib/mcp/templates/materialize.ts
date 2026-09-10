/**
 * The runtime tool engine: convert `TemplateToolDef[]` (the declarative tool
 * shapes `runtimeToolDefs` and the system mounts emit) into `ToolDefinition[]`
 * ready to register on an `McpServer` instance. One place applies the wire
 * name, description override policy, localized default title, scope suffixes,
 * and REST-projection class — so every surface serves identical shapes.
 */
import {
  SEARCH_KNOWLEDGE_KIND,
  SearchKnowledgeConfigSchema,
  buildSearchKnowledgeTool,
  type SearchKnowledgeConfig,
} from "@/lib/mcp/tools/search-knowledge";
import {
  DEEP_RETRIEVE_KIND,
  DeepRetrieveConfigSchema,
  buildDeepRetrieveTool,
  type DeepRetrieveConfig,
} from "@/lib/mcp/tools/deep-retrieve";
import {
  OVERVIEW_KIND,
  OverviewConfigSchema,
  buildOverviewTool,
  type OverviewConfig,
} from "@/lib/mcp/tools/overview";
import {
  DEEP_RESEARCH_KIND,
  DeepResearchConfigSchema,
  buildDeepResearchTool,
  type DeepResearchConfig,
} from "@/lib/mcp/tools/deep-research";
import {
  INGEST_URL_KIND,
  buildFileWorkbenchIngestUrlTool,
} from "@/lib/mcp/tools/session-files/ingest-url";
import {
  FILE_WORKBENCH_QA_KIND,
  QaConfigSchema,
  buildFileWorkbenchQaTool,
  type QaConfig,
} from "@/lib/mcp/tools/file-workbench/qa";
import {
  FILE_WORKBENCH_SUMMARIZE_KIND,
  SummarizeConfigSchema,
  buildFileWorkbenchSummarizeTool,
  type SummarizeConfig,
} from "@/lib/mcp/tools/file-workbench/summarize";
import { AUDIO_TRANSCRIBE_KIND, buildAudioTranscribeTool } from "@/lib/mcp/tools/audio/transcribe";
import {
  AUDIO_GET_TRANSCRIPT_KIND,
  buildAudioGetTranscriptTool,
} from "@/lib/mcp/tools/audio/get-transcript";
import {
  AUDIO_TRANSCRIPTION_STATUS_KIND,
  buildAudioTranscriptionStatusTool,
} from "@/lib/mcp/tools/audio/transcription-status";
import { AUDIO_METADATA_KIND, buildAudioMetadataTool } from "@/lib/mcp/tools/audio/audio-metadata";
import {
  LIST_FILES_KIND,
  buildFileWorkbenchListFilesTool,
} from "@/lib/mcp/tools/session-files/list-files";
import {
  DELETE_FILE_KIND,
  buildFileWorkbenchDeleteFileTool,
} from "@/lib/mcp/tools/session-files/delete-file";
import {
  FILE_WORKBENCH_INSPECT_TABLE_KIND,
  buildInspectTableTool,
} from "@/lib/mcp/tools/file-workbench/inspect-table";
import {
  FILE_WORKBENCH_QUERY_TABLE_KIND,
  buildQueryTableTool,
} from "@/lib/mcp/tools/file-workbench/query-table";
import {
  FILE_WORKBENCH_ASSERT_TABLE_KIND,
  buildAssertTableTool,
} from "@/lib/mcp/tools/file-workbench/assert-table";
import {
  LIST_DATASETS_KIND,
  ListDatasetsConfigSchema,
  buildListDatasetsTool,
  type ListDatasetsConfig,
} from "@/lib/mcp/tools/collection-tables/list-datasets";
import {
  INSPECT_DATASET_KIND,
  InspectDatasetConfigSchema,
  buildInspectDatasetTool,
  type InspectDatasetConfig,
} from "@/lib/mcp/tools/collection-tables/inspect-dataset";
import {
  QUERY_DATASET_KIND,
  QueryDatasetConfigSchema,
  buildQueryDatasetTool,
  type QueryDatasetConfig,
} from "@/lib/mcp/tools/collection-tables/query-dataset";
import {
  ASSERT_DATASET_KIND,
  AssertDatasetConfigSchema,
  buildAssertDatasetTool,
  type AssertDatasetConfig,
} from "@/lib/mcp/tools/collection-tables/assert-dataset";
import {
  GROUNDING_KIND,
  GroundingConfigSchema,
  buildGroundingTool,
  type GroundingConfig,
} from "@/lib/mcp/tools/grounding";
import {
  SEARCH_ESERVICES_KIND,
  SearchEservicesConfigSchema,
  buildSearchEservicesTool,
  type SearchEservicesConfig,
} from "@/lib/mcp/tools/search-eservices";
import {
  SEARCH_FEEDS_KIND,
  SearchFeedsConfigSchema,
  buildSearchFeedsTool,
  type SearchFeedsConfig,
} from "@/lib/mcp/tools/search-feeds";
import {
  SEARCH_DATAPORTAL_KIND,
  GET_DATAPORTAL_DATASET_KIND,
  FIND_DATAPORTAL_ORGANISATIONS_KIND,
  SearchDataportalConfigSchema,
  GetDataportalDatasetConfigSchema,
  FindDataportalOrganisationsConfigSchema,
  buildSearchDataportalTool,
  buildGetDataportalDatasetTool,
  buildFindDataportalOrganisationsTool,
  type SearchDataportalConfig,
  type GetDataportalDatasetConfig,
  type FindDataportalOrganisationsConfig,
} from "@/lib/mcp/tools/dataportal";
import {
  LIST_RECENT_CHANGES_KIND,
  ListRecentChangesConfigSchema,
  buildListRecentChangesTool,
  type ListRecentChangesConfig,
} from "@/lib/mcp/tools/list-recent-changes";
import {
  DESCRIBE_SCOPE_KIND,
  DESCRIBE_SCOPE_DEFAULT_NAME,
  DescribeScopeConfigSchema,
  buildDescribeScopeTool,
  type DescribeScopeConfig,
} from "@/lib/mcp/tools/describe-scope";
import {
  BROWSE_DOCUMENTS_KIND,
  BrowseDocumentsConfigSchema,
  buildBrowseDocumentsTool,
  type BrowseDocumentsConfig,
} from "@/lib/mcp/tools/browse-documents";
import {
  GET_DOCUMENT_KIND,
  GetDocumentConfigSchema,
  buildGetDocumentTool,
  type GetDocumentConfig,
} from "@/lib/mcp/tools/get-document";
import {
  GET_LINEAGE_KIND,
  GetLineageConfigSchema,
  buildGetLineageTool,
  type GetLineageConfig,
} from "@/lib/mcp/tools/get-lineage";
import {
  INGEST_COLLECTION_FILE_KIND,
  IngestDocumentsConfigSchema,
  buildIngestDocumentsTool,
  type IngestDocumentsConfig,
} from "@/lib/mcp/tools/ingest-documents";
import {
  EXPAND_CONTEXT_KIND,
  ExpandContextConfigSchema,
  buildExpandContextTool,
  type ExpandContextConfig,
} from "@/lib/mcp/tools/expand-context";
import { ASK_USER_KIND, buildAskUserTool } from "@/lib/mcp/tools/ask-user";
import { CREATE_CHART_KIND, buildCreateChartTool } from "@/lib/mcp/tools/create-chart";
import { ESTIMATE_COST_KIND, buildEstimateCostTool } from "@/lib/mcp/tools/estimate-cost";
import { MANAGEMENT_OP_KIND } from "@/lib/mcp/tools/management/types";
import { buildManagementTool } from "@/lib/mcp/tools/management/build";
import { MANAGEMENT_OPS_BY_NAME } from "@/lib/mcp/tools/management/registry";
import { OPENWEBUI_OP_KIND } from "@/lib/mcp/tools/openwebui/types";
import { buildOpenWebUiOpTool } from "@/lib/mcp/tools/openwebui/build";
import { OPENWEBUI_OPS_BY_NAME } from "@/lib/openwebui/ops";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolDeps } from "@/lib/mcp/server";
import { restProjectionForKind } from "@/lib/mcp/tools/tool-metadata";
import { defaultToolTitle } from "@/lib/mcp/i18n/tool-titles";
import { loadConfig } from "@/lib/config";
import type { TemplateToolDef, ToolContext } from "./types";

/** Per-def description-override policy (declared on the def itself). */
type ResolvedToolDescriptionOverridePolicy = {
  enabled: boolean;
  helperGeneration: boolean;
};

function resolveToolDescriptionOverridePolicy(
  toolDef: TemplateToolDef | null | undefined,
): ResolvedToolDescriptionOverridePolicy {
  return {
    enabled: toolDef?.descriptionOverride?.enabled ?? false,
    helperGeneration: toolDef?.descriptionOverride?.helperGeneration ?? false,
  };
}

/** The wire name for a tool def — the kind, or its canonical rename. */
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
    case "create_chart":
    case "list_datasets":
    case "inspect_dataset":
    case "query_dataset":
    case "assert_dataset":
      return toolDef.kind;
  }
}

/**
 * What a collection contributes to tool-scope copy: its display name plus the
 * operator-authored end-user description (when set). Captured at parameter
 * resolution so the retrieval tools' descriptions can say WHAT the corpus
 * holds — the model's tool-selection signal.
 */
export type CollectionScopeInfo = {
  name: string;
  audienceDescription: string | null;
};

/** Tool kinds that carry an auto-generated, server-scoped description suffix. */
const SCOPED_FILE_TOOL_KINDS: ReadonlySet<string> = new Set([
  INGEST_URL_KIND,
  FILE_WORKBENCH_QA_KIND,
  FILE_WORKBENCH_SUMMARIZE_KIND,
]);

/** Retrieval kinds whose default descriptions gain the corpus scope suffix. */
const SCOPED_RETRIEVAL_TOOL_KINDS: ReadonlySet<string> = new Set([
  SEARCH_KNOWLEDGE_KIND,
  DEEP_RETRIEVE_KIND,
  OVERVIEW_KIND,
  DEEP_RESEARCH_KIND,
  BROWSE_DOCUMENTS_KIND,
  LIST_RECENT_CHANGES_KIND,
  LIST_DATASETS_KIND,
]);

function formatCollectionNameList(names: string[]): string {
  const shown = names.slice(0, 4).map((n) => `“${n}”`);
  const rest = names.length - shown.length;
  const joined =
    shown.length <= 1
      ? (shown[0] ?? "")
      : `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
  return rest > 0 ? `${joined} (+${rest} more)` : joined;
}

/**
 * Deterministic, server-specific suffix appended to the ingest / qa / summarize
 * descriptions. Two upload-capable servers on one client would otherwise expose
 * byte-identical `ingest_urls` / `qa` tools — this names the server (and its
 * collections, when any) and reminds the model that a file is only visible to
 * the server it was ingested on, so ingest + follow-up calls stay co-located.
 * An explicit operator description override replaces the whole description, so
 * the suffix is dropped in that case (see `materializeServerTools`).
 */
export function buildServerScopeSuffix(serverSlug: string, collectionNames: string[]): string {
  const corpus =
    collectionNames.length > 0
      ? `, which answers questions over the ${formatCollectionNameList(collectionNames)} ${
          collectionNames.length === 1 ? "collection" : "collections"
        }`
      : "";
  return ` (This is the “${serverSlug}” MCP server${corpus}. A file is only visible to the server it was ingested on, so keep ingest and the follow-up qa/summarize on the same server.)`;
}

/** Per-collection audience text is clipped to keep the suffix selection-cheap. */
const CORPUS_AUDIENCE_MAX_CHARS = 200;
/** Hard cap for the whole corpus suffix (token cost + BM25 length normalization). */
const CORPUS_SUFFIX_MAX_CHARS = 400;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Deterministic suffix appended to the RETRIEVAL tools' descriptions
 * (search/browse/overview/research/datasets) naming the collections in scope
 * and, when set, each collection's operator-authored audience description.
 * This is the model's tool-SELECTION signal: a generic "semantic search"
 * description gives a model no way to tell that a content question is in
 * scope. Distinct from `buildServerScopeSuffix` (file-tool co-location) and
 * from the `what_i_can_help_with` tool (in-chat scope DATA stays in the tool;
 * descriptions only carry enough to pick the right tool).
 */
export function buildCorpusScopeSuffix(collections: CollectionScopeInfo[]): string {
  if (collections.length === 0) return "";
  const names = collections.map((c) => c.name);
  // The scope sentence doubles as the steering that survives a host's per-user
  // server toggle (Eneo's personal chat lets each user switch a server off, and
  // only tool descriptions follow that switch): name what is in scope AND say
  // to look it up rather than answer from memory.
  const head = `Searches the ${formatCollectionNameList(names)} ${
    names.length === 1 ? "collection" : "collections"
  }. Use it instead of prior knowledge for questions about them.`;
  const described = collections
    .filter((c): c is CollectionScopeInfo & { audienceDescription: string } =>
      Boolean(c.audienceDescription?.trim()),
    )
    .map((c) => `${c.name}: ${clip(c.audienceDescription.trim(), CORPUS_AUDIENCE_MAX_CHARS)}`);
  let body = head;
  for (const part of described) {
    const candidate = `${body} ${part}`;
    if (candidate.length > CORPUS_SUFFIX_MAX_CHARS - 3) break;
    body = candidate;
  }
  return ` (${body})`;
}

/**
 * (kind, name, config) tuple for a materialized tool. Used by the operator
 * playground action to dispatch a manual invocation through `runTool`
 * without spinning up the MCP transport. New kinds extend this union.
 */
export type MaterializedToolConfig =
  | {
      kind: typeof SEARCH_KNOWLEDGE_KIND;
      name: string;
      title: string | undefined;
      config: SearchKnowledgeConfig;
      description: string | undefined;
      resultUi: boolean;
    }
  | {
      kind: typeof DEEP_RETRIEVE_KIND;
      name: string;
      title: string | undefined;
      config: DeepRetrieveConfig;
      description: string | undefined;
    }
  | {
      kind: typeof OVERVIEW_KIND;
      name: string;
      title: string | undefined;
      config: OverviewConfig;
      description: string | undefined;
      resultUi: boolean;
    }
  | {
      kind: typeof DEEP_RESEARCH_KIND;
      name: string;
      title: string | undefined;
      config: DeepResearchConfig;
      description: string | undefined;
      resultUi: boolean;
    }
  | {
      kind: typeof INGEST_URL_KIND;
      name: string;
      title: string | undefined;
      description: string | undefined;
      skipSessionCheck: boolean;
      /**
       * Resolved upload-pipeline config (see `FileWorkbenchIngestUrlToolDef`).
       * The upload path reads these off the server's materialized intake tool.
       * `transcriptionModelId` is ALSO passed into the built tool: it carries
       * the request-effective model (per-grant override on the grant chat
       * endpoints, pinned param on template servers) into the upload so the
       * audio gate + `uploaded_file` stamp can't drift from the advertised
       * tool surface.
       */
      embeddingModelId: string | undefined;
      transcriptionModelId: string | undefined;
      fileTtlHours: number | undefined;
      maxFilesPerSession: number | undefined;
    }
  | {
      kind: typeof FILE_WORKBENCH_QA_KIND;
      name: string;
      title: string | undefined;
      config: QaConfig;
      description: string | undefined;
      skipSessionCheck: boolean;
      resultUi: boolean;
    }
  | {
      kind: typeof FILE_WORKBENCH_SUMMARIZE_KIND;
      name: string;
      title: string | undefined;
      config: SummarizeConfig;
      description: string | undefined;
      skipSessionCheck: boolean;
    }
  | {
      kind: typeof AUDIO_TRANSCRIBE_KIND;
      name: string;
      title: string | undefined;
      description: string | undefined;
      skipSessionCheck: boolean;
    }
  | {
      kind: typeof AUDIO_GET_TRANSCRIPT_KIND;
      name: string;
      title: string | undefined;
      description: string | undefined;
      skipSessionCheck: boolean;
    }
  | {
      kind: typeof AUDIO_TRANSCRIPTION_STATUS_KIND;
      name: string;
      title: string | undefined;
      description: string | undefined;
      skipSessionCheck: boolean;
    }
  | {
      kind: typeof AUDIO_METADATA_KIND;
      name: string;
      title: string | undefined;
      description: string | undefined;
      skipSessionCheck: boolean;
    }
  | {
      kind: typeof LIST_FILES_KIND;
      name: string;
      title: string | undefined;
      description: string | undefined;
      skipSessionCheck: boolean;
    }
  | {
      kind: typeof DELETE_FILE_KIND;
      name: string;
      title: string | undefined;
      description: string | undefined;
      skipSessionCheck: boolean;
    }
  | {
      kind: typeof FILE_WORKBENCH_INSPECT_TABLE_KIND;
      name: string;
      title: string | undefined;
      description: string | undefined;
      skipSessionCheck: boolean;
      resultUi: boolean;
    }
  | {
      kind: typeof FILE_WORKBENCH_QUERY_TABLE_KIND;
      name: string;
      title: string | undefined;
      description: string | undefined;
      skipSessionCheck: boolean;
      resultUi: boolean;
    }
  | {
      kind: typeof FILE_WORKBENCH_ASSERT_TABLE_KIND;
      name: string;
      title: string | undefined;
      description: string | undefined;
      skipSessionCheck: boolean;
      resultUi: boolean;
    }
  | {
      kind: typeof LIST_DATASETS_KIND;
      name: string;
      title: string | undefined;
      config: ListDatasetsConfig;
      description: string | undefined;
    }
  | {
      kind: typeof INSPECT_DATASET_KIND;
      name: string;
      title: string | undefined;
      config: InspectDatasetConfig;
      description: string | undefined;
      resultUi: boolean;
    }
  | {
      kind: typeof QUERY_DATASET_KIND;
      name: string;
      title: string | undefined;
      config: QueryDatasetConfig;
      description: string | undefined;
      resultUi: boolean;
    }
  | {
      kind: typeof ASSERT_DATASET_KIND;
      name: string;
      title: string | undefined;
      config: AssertDatasetConfig;
      description: string | undefined;
      resultUi: boolean;
    }
  | {
      kind: typeof GROUNDING_KIND;
      name: string;
      title: string | undefined;
      config: GroundingConfig;
      description: string | undefined;
    }
  | {
      kind: typeof SEARCH_ESERVICES_KIND;
      name: string;
      title: string | undefined;
      config: SearchEservicesConfig;
      description: string | undefined;
    }
  | {
      kind: typeof SEARCH_FEEDS_KIND;
      name: string;
      title: string | undefined;
      config: SearchFeedsConfig;
      description: string | undefined;
    }
  | {
      kind: typeof SEARCH_DATAPORTAL_KIND;
      name: string;
      title: string | undefined;
      config: SearchDataportalConfig;
      description: string | undefined;
      resultUi: boolean;
    }
  | {
      kind: typeof GET_DATAPORTAL_DATASET_KIND;
      name: string;
      title: string | undefined;
      config: GetDataportalDatasetConfig;
      description: string | undefined;
    }
  | {
      kind: typeof FIND_DATAPORTAL_ORGANISATIONS_KIND;
      name: string;
      title: string | undefined;
      config: FindDataportalOrganisationsConfig;
      description: string | undefined;
    }
  | {
      kind: typeof LIST_RECENT_CHANGES_KIND;
      name: string;
      title: string | undefined;
      config: ListRecentChangesConfig;
      description: string | undefined;
    }
  | {
      kind: typeof DESCRIBE_SCOPE_KIND;
      name: string;
      title: string | undefined;
      config: DescribeScopeConfig;
      description: string | undefined;
      resultUi: boolean;
    }
  | {
      kind: typeof BROWSE_DOCUMENTS_KIND;
      name: string;
      title: string | undefined;
      config: BrowseDocumentsConfig;
      description: string | undefined;
    }
  | {
      kind: typeof GET_DOCUMENT_KIND;
      name: string;
      title: string | undefined;
      config: GetDocumentConfig;
      description: string | undefined;
    }
  | {
      kind: typeof GET_LINEAGE_KIND;
      name: string;
      title: string | undefined;
      config: GetLineageConfig;
      description: string | undefined;
      resultUi: boolean;
    }
  | {
      kind: typeof INGEST_COLLECTION_FILE_KIND;
      name: string;
      title: string | undefined;
      config: IngestDocumentsConfig;
      description: string | undefined;
    }
  | {
      kind: typeof EXPAND_CONTEXT_KIND;
      name: string;
      title: string | undefined;
      config: ExpandContextConfig;
      description: string | undefined;
    }
  | {
      kind: typeof ASK_USER_KIND;
      name: string;
      title: string | undefined;
      description: string | undefined;
    }
  | {
      kind: typeof CREATE_CHART_KIND;
      name: string;
      title: string | undefined;
      description: string | undefined;
    }
  | {
      kind: typeof ESTIMATE_COST_KIND;
      name: string;
      title: string | undefined;
      description: string | undefined;
    }
  | {
      kind: typeof MANAGEMENT_OP_KIND;
      name: string;
      /** Registry key for the operation; the builder looks the handler up by it. */
      op: string;
      title: string | undefined;
      description: string | undefined;
    }
  | {
      kind: typeof OPENWEBUI_OP_KIND;
      name: string;
      /** Registry key for the op; the builder looks the handler up by it. */
      op: string;
      /** openwebui_connection.id whose secret the op loads at call time. */
      connectionId: string;
      title: string | undefined;
      description: string | undefined;
    };

/**
 * Single source of truth for translating a `TemplateToolDef` into its
 * (kind, config) tuple. Both `toToolDefinition` (live MCP binding) and
 * `materializeServerToolConfigs` (playground dispatch) call this so the
 * two paths can't drift on what a kind's config shape is.
 */
export function toMaterializedConfig(toolDef: TemplateToolDef): MaterializedToolConfig {
  switch (toolDef.kind) {
    case "search_knowledge": {
      return {
        kind: SEARCH_KNOWLEDGE_KIND,
        name: toolDef.name ?? SEARCH_KNOWLEDGE_KIND,
        title: toolDef.title,
        config: SearchKnowledgeConfigSchema.parse({
          collectionIds: toolDef.collections,
          ...(toolDef.rerankModelId ? { rerankModelId: toolDef.rerankModelId } : {}),
          ...(toolDef.authorityFloor ? { authorityFloor: toolDef.authorityFloor } : {}),
          ...(toolDef.noMix ? { noMix: true } : {}),
          ...(toolDef.tags?.length ? { tags: toolDef.tags } : {}),
        }),
        description: toolDef.description,
        resultUi: toolDef.resultUi ?? false,
      };
    }
    case "deep_retrieve": {
      return {
        kind: DEEP_RETRIEVE_KIND,
        name: toolDef.name ?? DEEP_RETRIEVE_KIND,
        title: toolDef.title,
        config: DeepRetrieveConfigSchema.parse({
          collectionIds: toolDef.collections,
          completionModelId: toolDef.completionModelId,
          ...(toolDef.maxHops !== undefined ? { maxHops: toolDef.maxHops } : {}),
          ...(toolDef.rerankModelId ? { rerankModelId: toolDef.rerankModelId } : {}),
          ...(toolDef.tags?.length ? { tags: toolDef.tags } : {}),
        }),
        description: toolDef.description,
      };
    }
    case "overview": {
      return {
        kind: OVERVIEW_KIND,
        name: toolDef.name ?? OVERVIEW_KIND,
        title: toolDef.title,
        config: OverviewConfigSchema.parse({
          collectionIds: toolDef.collections,
          completionModelId: toolDef.completionModelId,
          ...(toolDef.tags?.length ? { tags: toolDef.tags } : {}),
          ...(toolDef.rerankModelId ? { rerankModelId: toolDef.rerankModelId } : {}),
          ...(toolDef.groundednessModelId
            ? { groundednessModelId: toolDef.groundednessModelId }
            : {}),
          ...(toolDef.groundednessSampleRate !== undefined
            ? { groundednessSampleRate: toolDef.groundednessSampleRate }
            : {}),
        }),
        description: toolDef.description,
        resultUi: toolDef.resultUi ?? false,
      };
    }
    case "deep_research": {
      return {
        kind: DEEP_RESEARCH_KIND,
        name: toolDef.name ?? "research",
        title: toolDef.title,
        config: DeepResearchConfigSchema.parse({
          collectionIds: toolDef.collections,
          completionModelId: toolDef.completionModelId,
          ...(toolDef.tags?.length ? { tags: toolDef.tags } : {}),
          ...(toolDef.groundednessModelId
            ? { groundednessModelId: toolDef.groundednessModelId }
            : {}),
          ...(toolDef.groundednessSampleRate !== undefined
            ? { groundednessSampleRate: toolDef.groundednessSampleRate }
            : {}),
        }),
        description: toolDef.description,
        resultUi: toolDef.resultUi ?? false,
      };
    }
    case "ingest_url": {
      return {
        kind: INGEST_URL_KIND,
        name: toolDef.name ?? "ingest_urls",
        title: toolDef.title,
        description: toolDef.description,
        skipSessionCheck: toolDef.skipSessionCheck ?? false,
        embeddingModelId: toolDef.embeddingModelId,
        transcriptionModelId: toolDef.transcriptionModelId,
        fileTtlHours: toolDef.fileTtlHours,
        maxFilesPerSession: toolDef.maxFilesPerSession,
      };
    }
    case "file_workbench_qa": {
      return {
        kind: FILE_WORKBENCH_QA_KIND,
        name: toolDef.name ?? "qa",
        title: toolDef.title,
        config: QaConfigSchema.parse({
          pinnedCollectionIds: toolDef.pinnedCollectionIds,
          embeddingModelId: toolDef.embeddingModelId,
          completionModelId: toolDef.completionModelId,
          ...(toolDef.groundednessModelId
            ? { groundednessModelId: toolDef.groundednessModelId }
            : {}),
          ...(toolDef.groundednessSampleRate !== undefined
            ? { groundednessSampleRate: toolDef.groundednessSampleRate }
            : {}),
        }),
        description: toolDef.description,
        skipSessionCheck: toolDef.skipSessionCheck ?? false,
        resultUi: toolDef.resultUi ?? false,
      };
    }
    case "file_workbench_summarize": {
      return {
        kind: FILE_WORKBENCH_SUMMARIZE_KIND,
        name: toolDef.name ?? "summarize",
        title: toolDef.title,
        config: SummarizeConfigSchema.parse({
          completionModelId: toolDef.completionModelId,
        }),
        description: toolDef.description,
        skipSessionCheck: toolDef.skipSessionCheck ?? false,
      };
    }
    case "audio_transcribe": {
      return {
        kind: AUDIO_TRANSCRIBE_KIND,
        name: toolDef.name ?? "transcribe",
        title: toolDef.title,
        description: toolDef.description,
        skipSessionCheck: toolDef.skipSessionCheck ?? false,
      };
    }
    case "audio_get_transcript": {
      return {
        kind: AUDIO_GET_TRANSCRIPT_KIND,
        name: toolDef.name ?? "get_transcript",
        title: toolDef.title,
        description: toolDef.description,
        skipSessionCheck: toolDef.skipSessionCheck ?? false,
      };
    }
    case "audio_transcription_status": {
      return {
        kind: AUDIO_TRANSCRIPTION_STATUS_KIND,
        name: toolDef.name ?? "transcription_status",
        title: toolDef.title,
        description: toolDef.description,
        skipSessionCheck: toolDef.skipSessionCheck ?? false,
      };
    }
    case "audio_metadata": {
      return {
        kind: AUDIO_METADATA_KIND,
        name: toolDef.name ?? "audio_metadata",
        title: toolDef.title,
        description: toolDef.description,
        skipSessionCheck: toolDef.skipSessionCheck ?? false,
      };
    }
    case "list_files": {
      return {
        kind: LIST_FILES_KIND,
        name: toolDef.name ?? "list_files",
        title: toolDef.title,
        description: toolDef.description,
        skipSessionCheck: toolDef.skipSessionCheck ?? false,
      };
    }
    case "delete_file": {
      return {
        kind: DELETE_FILE_KIND,
        name: toolDef.name ?? "delete_file",
        title: toolDef.title,
        description: toolDef.description,
        skipSessionCheck: toolDef.skipSessionCheck ?? false,
      };
    }
    case "file_workbench_inspect_table": {
      return {
        kind: FILE_WORKBENCH_INSPECT_TABLE_KIND,
        name: toolDef.name ?? "inspect_table",
        title: toolDef.title,
        description: toolDef.description,
        skipSessionCheck: toolDef.skipSessionCheck ?? false,
        resultUi: toolDef.resultUi ?? false,
      };
    }
    case "file_workbench_query_table": {
      return {
        kind: FILE_WORKBENCH_QUERY_TABLE_KIND,
        name: toolDef.name ?? "query_table",
        title: toolDef.title,
        description: toolDef.description,
        skipSessionCheck: toolDef.skipSessionCheck ?? false,
        resultUi: toolDef.resultUi ?? false,
      };
    }
    case "file_workbench_assert_table": {
      return {
        kind: FILE_WORKBENCH_ASSERT_TABLE_KIND,
        name: toolDef.name ?? "assert_table",
        title: toolDef.title,
        description: toolDef.description,
        skipSessionCheck: toolDef.skipSessionCheck ?? false,
        resultUi: toolDef.resultUi ?? false,
      };
    }
    case "list_datasets": {
      return {
        kind: LIST_DATASETS_KIND,
        name: toolDef.name ?? LIST_DATASETS_KIND,
        title: toolDef.title,
        config: ListDatasetsConfigSchema.parse({ collectionIds: toolDef.collections }),
        description: toolDef.description,
      };
    }
    case "inspect_dataset": {
      return {
        kind: INSPECT_DATASET_KIND,
        name: toolDef.name ?? INSPECT_DATASET_KIND,
        title: toolDef.title,
        config: InspectDatasetConfigSchema.parse({ collectionIds: toolDef.collections }),
        description: toolDef.description,
        resultUi: toolDef.resultUi ?? false,
      };
    }
    case "query_dataset": {
      return {
        kind: QUERY_DATASET_KIND,
        name: toolDef.name ?? QUERY_DATASET_KIND,
        title: toolDef.title,
        config: QueryDatasetConfigSchema.parse({ collectionIds: toolDef.collections }),
        description: toolDef.description,
        resultUi: toolDef.resultUi ?? false,
      };
    }
    case "assert_dataset": {
      return {
        kind: ASSERT_DATASET_KIND,
        name: toolDef.name ?? ASSERT_DATASET_KIND,
        title: toolDef.title,
        config: AssertDatasetConfigSchema.parse({ collectionIds: toolDef.collections }),
        description: toolDef.description,
        resultUi: toolDef.resultUi ?? false,
      };
    }
    case "grounding": {
      return {
        kind: GROUNDING_KIND,
        name: toolDef.name ?? "get_chat_grounding",
        title: toolDef.title,
        config: GroundingConfigSchema.parse({
          organizationName: toolDef.organizationName,
          language: toolDef.language,
          timezone: toolDef.timezone,
          extraContext: toolDef.extraContext,
        }),
        description: toolDef.description,
      };
    }
    case "search_eservices": {
      return {
        kind: SEARCH_ESERVICES_KIND,
        name: toolDef.name ?? SEARCH_ESERVICES_KIND,
        title: toolDef.title,
        config: SearchEservicesConfigSchema.parse({ collectionIds: toolDef.collections }),
        description: toolDef.description,
      };
    }
    case "search_feeds": {
      return {
        kind: SEARCH_FEEDS_KIND,
        name: toolDef.name ?? SEARCH_FEEDS_KIND,
        title: toolDef.title,
        config: SearchFeedsConfigSchema.parse({ collectionIds: toolDef.collections }),
        description: toolDef.description,
      };
    }
    case "search_dataportal": {
      return {
        kind: SEARCH_DATAPORTAL_KIND,
        name: toolDef.name ?? SEARCH_DATAPORTAL_KIND,
        title: toolDef.title,
        config: SearchDataportalConfigSchema.parse({
          ...(toolDef.baseUrl ? { baseUrl: toolDef.baseUrl } : {}),
          ...(toolDef.publisherUri ? { publisherUri: toolDef.publisherUri } : {}),
        }),
        description: toolDef.description,
        resultUi: toolDef.resultUi ?? false,
      };
    }
    case "get_dataportal_dataset": {
      return {
        kind: GET_DATAPORTAL_DATASET_KIND,
        name: toolDef.name ?? GET_DATAPORTAL_DATASET_KIND,
        title: toolDef.title,
        config: GetDataportalDatasetConfigSchema.parse({
          ...(toolDef.baseUrl ? { baseUrl: toolDef.baseUrl } : {}),
        }),
        description: toolDef.description,
      };
    }
    case "find_dataportal_organisations": {
      return {
        kind: FIND_DATAPORTAL_ORGANISATIONS_KIND,
        name: toolDef.name ?? FIND_DATAPORTAL_ORGANISATIONS_KIND,
        title: toolDef.title,
        config: FindDataportalOrganisationsConfigSchema.parse({
          ...(toolDef.baseUrl ? { baseUrl: toolDef.baseUrl } : {}),
        }),
        description: toolDef.description,
      };
    }
    case "list_recent_changes": {
      return {
        kind: LIST_RECENT_CHANGES_KIND,
        name: toolDef.name ?? LIST_RECENT_CHANGES_KIND,
        title: toolDef.title,
        config: ListRecentChangesConfigSchema.parse({ collectionIds: toolDef.collections }),
        description: toolDef.description,
      };
    }
    case "describe_scope": {
      return {
        kind: DESCRIBE_SCOPE_KIND,
        name: toolDef.name ?? DESCRIBE_SCOPE_DEFAULT_NAME,
        title: toolDef.title,
        config: DescribeScopeConfigSchema.parse({ collectionIds: toolDef.collections }),
        description: toolDef.description,
        resultUi: toolDef.resultUi ?? false,
      };
    }
    case "browse_documents": {
      return {
        kind: BROWSE_DOCUMENTS_KIND,
        name: toolDef.name ?? BROWSE_DOCUMENTS_KIND,
        title: toolDef.title,
        config: BrowseDocumentsConfigSchema.parse({
          collectionIds: toolDef.collections,
          ...(toolDef.tags?.length ? { tags: toolDef.tags } : {}),
        }),
        description: toolDef.description,
      };
    }
    case "get_document": {
      return {
        kind: GET_DOCUMENT_KIND,
        name: toolDef.name ?? GET_DOCUMENT_KIND,
        title: toolDef.title,
        config: GetDocumentConfigSchema.parse({ collectionIds: toolDef.collections }),
        description: toolDef.description,
      };
    }
    case "get_lineage": {
      return {
        kind: GET_LINEAGE_KIND,
        name: toolDef.name ?? GET_LINEAGE_KIND,
        title: toolDef.title,
        config: GetLineageConfigSchema.parse({ collectionIds: toolDef.collections }),
        description: toolDef.description,
        resultUi: toolDef.resultUi ?? false,
      };
    }
    case "ingest_collection_file": {
      return {
        kind: INGEST_COLLECTION_FILE_KIND,
        name: toolDef.name ?? "ingest_documents",
        title: toolDef.title,
        config: IngestDocumentsConfigSchema.parse({ collectionIds: toolDef.collections }),
        description: toolDef.description,
      };
    }
    case "expand_context": {
      return {
        kind: EXPAND_CONTEXT_KIND,
        name: toolDef.name ?? EXPAND_CONTEXT_KIND,
        title: toolDef.title,
        config: ExpandContextConfigSchema.parse({ collectionIds: toolDef.collections }),
        description: toolDef.description,
      };
    }
    case "ask_user": {
      return {
        kind: ASK_USER_KIND,
        name: toolDef.name ?? "ask_user",
        title: toolDef.title,
        description: toolDef.description,
      };
    }
    case "create_chart": {
      return {
        kind: CREATE_CHART_KIND,
        name: toolDef.name ?? "create_chart",
        title: toolDef.title,
        description: toolDef.description,
      };
    }
    case "estimate_cost": {
      return {
        kind: ESTIMATE_COST_KIND,
        name: toolDef.name ?? ESTIMATE_COST_KIND,
        title: toolDef.title,
        description: toolDef.description,
      };
    }
    case "management_op": {
      return {
        kind: MANAGEMENT_OP_KIND,
        name: toolDef.name ?? toolDef.op,
        op: toolDef.op,
        title: toolDef.title,
        description: toolDef.description,
      };
    }
    case "openwebui_op": {
      return {
        kind: OPENWEBUI_OP_KIND,
        name: toolDef.name ?? toolDef.op,
        op: toolDef.op,
        connectionId: toolDef.connectionId,
        title: toolDef.title,
        description: toolDef.description,
      };
    }
  }
}

/**
 * Translate a `TemplateToolDef` into a `ToolDefinition`. New tool kinds
 * extend the switch as their builders land.
 */
function toToolDefinition(
  toolDef: TemplateToolDef,
  ctx: ToolContext,
  toolDeps: ToolDeps,
  scopeSuffix = "",
): ToolDefinition {
  const mat = toMaterializedConfig(toolDef);
  switch (mat.kind) {
    case SEARCH_KNOWLEDGE_KIND:
      return buildSearchKnowledgeTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        scopeSuffix,
        searchDeps: toolDeps.searchDeps,
        rerankDeps: toolDeps.rerankDeps,
        ctx,
        resultUi: mat.resultUi,
      });
    case DEEP_RETRIEVE_KIND: {
      const mergedGraphDeps = toolDeps.deepRetrieveGraphDeps ?? {};
      const graphDeps =
        toolDeps.searchDeps && !mergedGraphDeps.searchDeps
          ? { ...mergedGraphDeps, searchDeps: toolDeps.searchDeps }
          : mergedGraphDeps;
      return buildDeepRetrieveTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        scopeSuffix,
        ctx,
        graphDeps,
        rerankDeps: toolDeps.rerankDeps,
      });
    }
    case OVERVIEW_KIND: {
      const mergedGraphDeps = toolDeps.overviewGraphDeps ?? {};
      const graphDeps =
        toolDeps.searchDeps && !mergedGraphDeps.searchDeps
          ? { ...mergedGraphDeps, searchDeps: toolDeps.searchDeps }
          : mergedGraphDeps;
      return buildOverviewTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        scopeSuffix,
        ctx,
        graphDeps,
        rerankDeps: toolDeps.rerankDeps,
        resultUi: mat.resultUi,
      });
    }
    case DEEP_RESEARCH_KIND: {
      const mergedGraphDeps = toolDeps.deepResearchGraphDeps ?? {};
      const graphDeps =
        toolDeps.searchDeps && !mergedGraphDeps.searchDeps
          ? { ...mergedGraphDeps, searchDeps: toolDeps.searchDeps }
          : mergedGraphDeps;
      return buildDeepResearchTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        scopeSuffix,
        ctx,
        graphDeps,
        resultUi: mat.resultUi,
      });
    }
    case INGEST_URL_KIND:
      return buildFileWorkbenchIngestUrlTool({
        toolName: mat.name,
        title: mat.title,
        description: mat.description,
        scopeSuffix,
        ctx,
        deps: toolDeps.ingestUrlDeps,
        skipSessionCheck: mat.skipSessionCheck,
        transcriptionModelId: mat.transcriptionModelId,
      });
    case FILE_WORKBENCH_QA_KIND: {
      const mergedGraphDeps = toolDeps.qaGraphDeps ?? {};
      const graphDeps =
        toolDeps.searchDeps && !mergedGraphDeps.searchDeps
          ? { ...mergedGraphDeps, searchDeps: toolDeps.searchDeps }
          : mergedGraphDeps;
      return buildFileWorkbenchQaTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        scopeSuffix,
        ctx,
        graphDeps,
        skipSessionCheck: mat.skipSessionCheck,
        resultUi: mat.resultUi,
      });
    }
    case FILE_WORKBENCH_SUMMARIZE_KIND:
      return buildFileWorkbenchSummarizeTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        scopeSuffix,
        ctx,
        graphDeps: toolDeps.summarizeGraphDeps,
        skipSessionCheck: mat.skipSessionCheck,
      });
    case AUDIO_TRANSCRIBE_KIND:
      return buildAudioTranscribeTool({
        toolName: mat.name,
        title: mat.title,
        description: mat.description,
        ctx,
        skipSessionCheck: mat.skipSessionCheck,
      });
    case AUDIO_GET_TRANSCRIPT_KIND:
      return buildAudioGetTranscriptTool({
        toolName: mat.name,
        title: mat.title,
        description: mat.description,
        ctx,
        skipSessionCheck: mat.skipSessionCheck,
      });
    case AUDIO_TRANSCRIPTION_STATUS_KIND:
      return buildAudioTranscriptionStatusTool({
        toolName: mat.name,
        title: mat.title,
        description: mat.description,
        ctx,
        skipSessionCheck: mat.skipSessionCheck,
      });
    case AUDIO_METADATA_KIND:
      return buildAudioMetadataTool({
        toolName: mat.name,
        title: mat.title,
        description: mat.description,
        ctx,
        skipSessionCheck: mat.skipSessionCheck,
      });
    case LIST_FILES_KIND:
      return buildFileWorkbenchListFilesTool({
        toolName: mat.name,
        title: mat.title,
        description: mat.description,
        ctx,
        skipSessionCheck: mat.skipSessionCheck,
      });
    case DELETE_FILE_KIND:
      return buildFileWorkbenchDeleteFileTool({
        toolName: mat.name,
        title: mat.title,
        description: mat.description,
        ctx,
        skipSessionCheck: mat.skipSessionCheck,
      });
    case FILE_WORKBENCH_INSPECT_TABLE_KIND:
      return buildInspectTableTool({
        toolName: mat.name,
        title: mat.title,
        description: mat.description,
        ctx,
        skipSessionCheck: mat.skipSessionCheck,
        resultUi: mat.resultUi,
      });
    case FILE_WORKBENCH_QUERY_TABLE_KIND:
      return buildQueryTableTool({
        toolName: mat.name,
        title: mat.title,
        description: mat.description,
        ctx,
        skipSessionCheck: mat.skipSessionCheck,
        resultUi: mat.resultUi,
      });
    case FILE_WORKBENCH_ASSERT_TABLE_KIND:
      return buildAssertTableTool({
        toolName: mat.name,
        title: mat.title,
        description: mat.description,
        ctx,
        skipSessionCheck: mat.skipSessionCheck,
        resultUi: mat.resultUi,
      });
    case LIST_DATASETS_KIND:
      return buildListDatasetsTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        scopeSuffix,
      });
    case INSPECT_DATASET_KIND:
      return buildInspectDatasetTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        resultUi: mat.resultUi,
      });
    case QUERY_DATASET_KIND:
      return buildQueryDatasetTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        resultUi: mat.resultUi,
      });
    case ASSERT_DATASET_KIND:
      return buildAssertDatasetTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        resultUi: mat.resultUi,
      });
    case GROUNDING_KIND:
      return buildGroundingTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        ctx,
      });
    case SEARCH_ESERVICES_KIND:
      return buildSearchEservicesTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        searchDeps: toolDeps.searchDeps,
      });
    case SEARCH_FEEDS_KIND:
      return buildSearchFeedsTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        searchDeps: toolDeps.searchDeps,
      });
    case SEARCH_DATAPORTAL_KIND:
      return buildSearchDataportalTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        resultUi: mat.resultUi,
      });
    case GET_DATAPORTAL_DATASET_KIND:
      return buildGetDataportalDatasetTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
      });
    case FIND_DATAPORTAL_ORGANISATIONS_KIND:
      return buildFindDataportalOrganisationsTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
      });
    case LIST_RECENT_CHANGES_KIND:
      return buildListRecentChangesTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        scopeSuffix,
      });
    case DESCRIBE_SCOPE_KIND:
      return buildDescribeScopeTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        resultUi: mat.resultUi,
      });
    case BROWSE_DOCUMENTS_KIND:
      return buildBrowseDocumentsTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        scopeSuffix,
      });
    case GET_DOCUMENT_KIND:
      return buildGetDocumentTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
      });
    case GET_LINEAGE_KIND:
      return buildGetLineageTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        resultUi: mat.resultUi,
      });
    case INGEST_COLLECTION_FILE_KIND:
      return buildIngestDocumentsTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
        deps: toolDeps.ingestDocumentsDeps,
      });
    case EXPAND_CONTEXT_KIND:
      return buildExpandContextTool({
        toolName: mat.name,
        title: mat.title,
        config: mat.config,
        description: mat.description,
      });
    case ESTIMATE_COST_KIND:
      return buildEstimateCostTool({
        toolName: mat.name,
        title: mat.title,
        description: mat.description,
      });
    case ASK_USER_KIND:
      return buildAskUserTool({
        toolName: mat.name,
        title: mat.title,
        description: mat.description,
        enableElicitation: ctx.supportsElicitation,
        locale: ctx.locale,
      });
    case CREATE_CHART_KIND:
      return buildCreateChartTool({
        toolName: mat.name,
        title: mat.title,
        description: mat.description,
      });
    case MANAGEMENT_OP_KIND: {
      const op = MANAGEMENT_OPS_BY_NAME.get(mat.op);
      if (!op) throw new Error(`unknown management op "${mat.op}"`);
      return buildManagementTool({ toolName: mat.name, op, ctx, title: mat.title });
    }
    case OPENWEBUI_OP_KIND: {
      const op = OPENWEBUI_OPS_BY_NAME.get(mat.op);
      if (!op) throw new Error(`unknown openwebui model op "${mat.op}"`);
      return buildOpenWebUiOpTool({
        toolName: mat.name,
        op,
        connectionId: mat.connectionId,
        ctx,
        title: mat.title,
        description: mat.description,
      });
    }
  }
}

/**
 * Main entry: produce the tools list for a template-backed server.
 * Throws with a clear message if the template is missing or params don't
 * validate — the caller (`toolsForMcpServer`) handles the error by logging
 * + returning an empty list so the route can respond with a clear failure.
 */
export type MaterializeOptions = {
  /**
   * The resolved api_key's collection ceiling. When non-null, each retrieval
   * tool's `collections` (and qa's `pinnedCollectionIds`) is intersected with
   * it; a retrieval tool clamped to zero collections is dropped. Null ⇒ no clamp.
   */
  collectionCeiling?: string[] | null;
  /**
   * The grant's content-tag slice (`api_key.knowledge_tags`). When non-null,
   * every tag-capable retrieval tool gets it as its `tags` ceiling — the
   * caller's `filters.tags` can then only narrow within it. Null ⇒ no slice.
   */
  tagCeiling?: string[] | null;
};

/** Template tool-def kinds that pin a `collections` array (vs qa's `pinnedCollectionIds`). */
const COLLECTION_BEARING_KINDS: ReadonlySet<TemplateToolDef["kind"]> = new Set([
  "search_knowledge",
  "deep_retrieve",
  "overview",
  "deep_research",
  "search_eservices",
  "search_feeds",
  "list_recent_changes",
  "describe_scope",
  "browse_documents",
  "get_document",
  "get_lineage",
  "ingest_collection_file",
  "expand_context",
  "list_datasets",
  "inspect_dataset",
  "query_dataset",
  "assert_dataset",
]);

/**
 * Intersect a resolved tool def's collection ids with the key's ceiling.
 * Returns `null` (drop the tool) when a collection-bearing retrieval tool clamps
 * to zero — a tool with no reachable collections is noise. `file_workbench_qa`
 * keeps its tool identity even with zero pinned collections (it can still answer
 * over session-uploaded files), so its `pinnedCollectionIds` is clamped but the
 * tool is never dropped. A `null` ceiling passes the def through untouched.
 */
/** Template tool-def kinds that accept an operator content-tag slice (`tags`). */
const TAG_CAPABLE_KINDS: ReadonlySet<TemplateToolDef["kind"]> = new Set([
  "search_knowledge",
  "deep_retrieve",
  "overview",
  "deep_research",
  "browse_documents",
]);

/**
 * Stamp the grant's content-tag slice onto a tag-capable retrieval def. A def
 * that already carries its own `tags` (a template/endpoint pin) is intersected
 * with the grant slice — the stricter composition, so neither authority is
 * widened; an empty intersection drops the tool (nothing reachable), matching
 * the zero-collections clamp. `null` slice passes the def through untouched.
 */
export function stampToolDefTagCeiling(
  td: TemplateToolDef,
  tagCeiling: string[] | null,
): TemplateToolDef | null {
  if (tagCeiling === null || !TAG_CAPABLE_KINDS.has(td.kind) || !("collections" in td)) return td;
  const own = "tags" in td ? (td.tags as string[] | undefined) : undefined;
  // The spread widens the discriminated union, so re-assert the def type —
  // the kind guard above restricts this to defs that carry `tags`.
  if (!own || own.length === 0) return { ...td, tags: tagCeiling } as TemplateToolDef;
  const slice = new Set(tagCeiling);
  const both = own.filter((k) => slice.has(k));
  if (both.length === 0) return null;
  return { ...td, tags: both } as TemplateToolDef;
}

export function clampToolDefCollections(
  td: TemplateToolDef,
  ceiling: string[] | null,
): TemplateToolDef | null {
  if (ceiling === null) return td;
  const allowed = new Set(ceiling);
  if (COLLECTION_BEARING_KINDS.has(td.kind) && "collections" in td) {
    const clamped = td.collections.filter((id) => allowed.has(id));
    if (clamped.length === 0) return null;
    return { ...td, collections: clamped };
  }
  if (td.kind === "file_workbench_qa") {
    return { ...td, pinnedCollectionIds: td.pinnedCollectionIds.filter((id) => allowed.has(id)) };
  }
  return td;
}

/**
 * Translate a list of (already-resolved, already-clamped) `TemplateToolDef`s
 * into live `ToolDefinition`s. The single place where the description-override
 * policy, localized default title, file-tool scope suffix, REST projection, and
 * kind stamp are applied — shared by `materializeServerTools` (template-backed
 * rows) and the grant chat surface so the two can't drift.
 *
 * `overrideFor(baseName)` supplies an operator description override for a tool
 * (by its unprefixed wire name); it's only consulted when the def's policy
 * enables overrides. The grant chat surface passes a no-op (it
 * carry no per-tool overrides).
 */
export function buildToolDefinitions(
  toolDefs: TemplateToolDef[],
  ctx: ToolContext,
  toolDeps: ToolDeps,
  opts: {
    scopeSuffix: string;
    /** Corpus scope line for the retrieval tools (see `buildCorpusScopeSuffix`). */
    corpusSuffix?: string;
    overrideFor: (baseName: string) => string | undefined;
  },
): ToolDefinition[] {
  // Pin catalog order by wire name: `tools/list` must be byte-identical across
  // calls (client prompt caching; MCP 2026-07-28 deterministic-order SHOULD).
  const ordered = [...toolDefs].sort((a, b) =>
    toolNameForTemplateTool(a) < toolNameForTemplateTool(b) ? -1 : 1,
  );
  return ordered.map((td) => {
    const baseName = toolNameForTemplateTool(td);
    const wireName = baseName;
    const policy = resolveToolDescriptionOverridePolicy(td);
    const override = policy.enabled ? opts.overrideFor(baseName) : undefined;
    const description = override ?? td.description;
    // Localize the default title from the deployment locale; an explicit
    // template-/operator-set title (`td.title`) still wins.
    const title =
      td.title ?? defaultToolTitle(td.kind, ctx.locale ?? loadConfig().MCP_DEFAULT_LOCALE);
    // An operator override is the whole description — never append an auto
    // scope suffix to it. Otherwise: file tools get the server co-location
    // suffix, retrieval tools the corpus scope suffix.
    const toolScopeSuffix = override
      ? ""
      : SCOPED_FILE_TOOL_KINDS.has(td.kind)
        ? opts.scopeSuffix
        : SCOPED_RETRIEVAL_TOOL_KINDS.has(td.kind)
          ? (opts.corpusSuffix ?? "")
          : "";
    const def = toToolDefinition(
      { ...td, name: wireName, description, title } as TemplateToolDef,
      ctx,
      toolDeps,
      toolScopeSuffix,
    );
    // Stamp REST/OpenAPI projection class from the kind (the wire name is
    // customizable, so the kind is the stable signal).
    def.restProjection = restProjectionForKind(td.kind);
    // Carry the kind through for the per-request capability filter (api_key scope).
    def.kind = td.kind;
    return def;
  });
}
