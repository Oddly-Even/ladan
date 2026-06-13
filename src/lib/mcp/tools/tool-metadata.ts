import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { isSessionScopedToolKind } from "./capabilities";

export type ToolParamMeta = {
  name: string;
  type: string;
  required: boolean;
  description: string;
};

export type ToolKindMeta = {
  defaultTitle: string;
  defaultAnnotations: ToolAnnotations;
  defaultDescription: string;
  params: ToolParamMeta[];
};

export const TOOL_KIND_METADATA: Record<string, ToolKindMeta> = {
  search_knowledge: {
    defaultTitle: "Search knowledge",
    defaultDescription:
      "Semantic search over a knowledge collection. Pass a concise query (3-10 words) that captures the topic — do NOT echo the question verbatim and do NOT repeat words. Returns the top_k most relevant pages as a text summary plus one `resource` content block per hit with the full page content; resource URIs and `_meta.ladan.*` carry citation metadata.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "query",
        type: "string",
        required: true,
        description:
          "3-10 words describing the topic to retrieve. Avoid full sentences and repeated words.",
      },
      {
        name: "top_k",
        type: "integer",
        required: false,
        description: "Number of results to return (1-25, default 10)",
      },
    ],
  },
  deep_retrieve: {
    defaultTitle: "Deep retrieve",
    defaultDescription:
      "Deep, multi-hop search over a knowledge collection for hard or broad questions. Runs an internal retrieve → grade → refine loop and returns the most relevant, grounded passages — NOT a finished answer; you compose the answer from them. Prefer this over a plain search when one query is unlikely to surface everything (comparisons, multi-part questions, synthesis). Slower and more expensive than a single search, so use it when depth matters. Returns a text summary plus one `resource` content block per hit; resource URIs and `_meta.ladan.*` carry citation metadata.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "query",
        type: "string",
        required: true,
        description: "The question or topic to research, in natural language.",
      },
      {
        name: "top_k",
        type: "integer",
        required: false,
        description: "Number of ranked passages to return (1-25, default 8).",
      },
    ],
  },
  expand_context: {
    defaultTitle: "Expand context",
    defaultDescription:
      "Expand a search hit to its neighboring chunks for verification and surrounding context — without searching again. Pass the `chunk_id` from a search_knowledge / deep_retrieve hit's `_meta.ladan.chunkId` (or its full `ladan://…#chunk-…` citation `uri`), and `window` (chunks per side). Returns the chunks immediately before and after the anchor, in document order, with the same citation metadata as a search hit. Exact lookup, not a search.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "chunk_id",
        type: "string",
        required: false,
        description: "Chunk id from a search hit's `_meta.ladan.chunkId`.",
      },
      {
        name: "uri",
        type: "string",
        required: false,
        description: "A `ladan://…#chunk-{id}` citation URI from a search hit.",
      },
      {
        name: "window",
        type: "integer",
        required: false,
        description: "Chunks to return on each side of the anchor (0-3, default 1).",
      },
    ],
  },
  get_lineage: {
    defaultTitle: "Get lineage",
    defaultDescription:
      "Trace a search hit or document back to its origin — the provenance chain for verifying where retrieved content came from. Pass ONE of `chunk_id` (from a hit's `_meta.ladan.chunkId`), `document_id`, or `url` (exact document URL). Returns the owning document (content hash, index timestamps), its collection, the data source and crawl configuration that produced it, the crawl run that last saw it, and the recent per-URL fetch history. Exact read-only lookup, not a search.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "chunk_id",
        type: "string",
        required: false,
        description:
          "Chunk id from a search hit's `_meta.ladan.chunkId` (citation URI also works).",
      },
      {
        name: "document_id",
        type: "string",
        required: false,
        description: "Document id from browse_documents / search_knowledge.",
      },
      {
        name: "url",
        type: "string",
        required: false,
        description: "The document's canonical URL (exact match).",
      },
    ],
  },
  estimate_cost: {
    defaultTitle: "Estimate tool cost",
    defaultDescription:
      "Estimate what one call to a retrieval/synthesis tool is likely to cost, priced from this deployment's own usage history. Returns the per-phase call plan, each phase's historical average cost, and the total with currency. Read-only and instant — no LLM call.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "tool",
        type: "string",
        required: true,
        description:
          "Tool to price: search_knowledge, deep_retrieve, overview, deep_research, or qa.",
      },
      {
        name: "top_k",
        type: "integer",
        required: false,
        description: "overview only: sources summarized in the map phase (default 8).",
      },
      {
        name: "max_sub_questions",
        type: "integer",
        required: false,
        description: "deep_research only: planned sub-questions (default 3).",
      },
      {
        name: "max_hops",
        type: "integer",
        required: false,
        description: "deep_retrieve / deep_research: retrieve→grade rounds (default 2).",
      },
    ],
  },
  deep_research: {
    defaultTitle: "Deep research",
    defaultDescription:
      "Produce a structured, cited research report on a question by planning sub-questions, deep-retrieving evidence for each, and synthesizing across all of it. Returns finished multi-section prose with [n] citations, not passages. The deepest and most expensive strategy — reserve it for genuine research questions that span multiple angles; use search_knowledge for a fact and overview for a single 'overall picture'.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "query",
        type: "string",
        required: true,
        description: "The research question, in natural language.",
      },
      {
        name: "max_sub_questions",
        type: "integer",
        required: false,
        description: "How many sub-questions to break the question into (1-5, default 3).",
      },
    ],
  },
  grounding: {
    defaultTitle: "Get chat grounding",
    defaultDescription:
      "Returns today's date and organization-specific grounding context. Call this tool at the start of any conversation, and whenever the user asks about dates, deadlines, schedules, opening hours, fiscal years, or organization-specific terms. The response includes today's date in the configured locale, the organization name and primary language, plus any operator-configured context.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [],
  },
  ingest_url: {
    defaultTitle: "Ingest files from URLs",
    defaultDescription:
      "Ingest documents and data files — PDF, DOCX, Markdown, plain text, CSV, XLSX — from (signed) HTTPS URLs so you can ask about them with qa/summarize. Returns a file_id per URL usable by qa/summarize/list_files/delete_file in the same session.",
    defaultAnnotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    params: [
      {
        name: "urls",
        type: "string[]",
        required: true,
        description: "HTTPS URLs to ingest. Up to 20 per call.",
      },
    ],
  },
  file_workbench_qa: {
    defaultTitle: "Ask about documents",
    defaultDescription:
      "Ask a question against uploaded files (referenced by file_id) and the server's pinned collections. Returns a grounded answer with numbered citations.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "question",
        type: "string",
        required: true,
        description: "The user's question (1-2000 chars).",
      },
      {
        name: "file_ids",
        type: "string[]",
        required: true,
        description: "file_ids from ingest_urls / list_files.",
      },
      {
        name: "top_k",
        type: "integer",
        required: false,
        description: "Number of source passages to retrieve before synthesis (1-25, default 8).",
      },
    ],
  },
  audio_transcribe: {
    defaultTitle: "Transcribe audio",
    defaultDescription:
      "Start transcription of an uploaded audio file — billed per minute. Only call this when the user asks for the transcript or about the content (uploading alone is NOT a reason). This tool never returns the transcript: the job runs in the background and the response includes the estimated cost. To deliver the result, call get_transcript — with wait=true when the user wants it in this turn. Progress checks belong to transcription_status. Pass the composite file_id, or omit it for the most recent audio file in this session. NEVER tell the user you will come back with the result later — you cannot send messages after your turn ends.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "file_id",
        type: "string",
        required: false,
        description: "file_id from ingest / list_files. Omit to use the latest audio file.",
      },
    ],
  },
  audio_get_transcript: {
    defaultTitle: "Get transcript",
    defaultDescription:
      'Get the finished transcript of an uploaded audio file — free, never starts or re-bills a transcription. Pass the composite file_id, or omit it for the most recent audio file in this session. Returns the transcript as text with inline [mm:ss] markers (or SubRip/WebVTT subtitles via format "srt"/"vtt"), plus structured per-segment timings, the detected language, and the duration. If transcription is still running, set wait=true to wait for it within this call (bounded by the audio\'s length, at most ~2 minutes) — the call then returns the transcript, or a still-transcribing notice if time ran out. Do NOT call this in a polling loop. If the audio was never transcribed, this does not start one — call transcribe first.',
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "file_id",
        type: "string",
        required: false,
        description: "file_id from ingest / list_files. Omit to use the latest audio file.",
      },
      {
        name: "format",
        type: "string",
        required: false,
        description: 'Transcript text format: "text" (default), "srt", or "vtt".',
      },
      {
        name: "wait",
        type: "boolean",
        required: false,
        description: "Wait for a running transcription to finish (bounded) before returning.",
      },
    ],
  },
  audio_transcription_status: {
    defaultTitle: "Transcription status",
    defaultDescription:
      'Check the transcription status of an uploaded audio file — free, never starts or re-runs anything. ALWAYS use this tool (never transcribe) when the user asks about progress — "are you done?", "is it ready?", "how is it going?". Returns not_started (with the estimated cost of transcribing), transcribing, ready, or failed (with the error). Call transcribe only to start a transcription; call get_transcript to fetch the finished transcript. Pass the composite file_id, or omit it for the most recent audio file in this session.',
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "file_id",
        type: "string",
        required: false,
        description: "file_id from ingest / list_files. Omit to use the latest audio file.",
      },
    ],
  },
  audio_metadata: {
    defaultTitle: "Audio metadata",
    defaultDescription:
      "Return technical metadata for an uploaded audio file — duration, container, codec, bitrate, sample rate, channel count, plus file name/size/status, any embedded tags (title/artist/…), and the estimated cost of transcribing it. Pass the composite file_id, or omit it for the most recent audio file in this session. Probed from the file at ingest; free — no transcription is performed.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "file_id",
        type: "string",
        required: false,
        description: "file_id from ingest / list_files. Omit to use the latest audio file.",
      },
    ],
  },
  file_workbench_summarize: {
    defaultTitle: "Summarize a document",
    defaultDescription:
      "Summarize a single uploaded file via map-reduce. Pass the composite file_id from ingest_urls / list_files. Choose a style: executive | bullets | section_by_section.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "file_id",
        type: "string",
        required: true,
        description: "file_id from ingest_urls / list_files.",
      },
      {
        name: "style",
        type: "enum",
        required: false,
        description: "Output shape — executive (default), bullets, or section_by_section.",
      },
    ],
  },
  list_files: {
    defaultTitle: "List uploaded files",
    defaultDescription:
      "List files uploaded in the current chat session. Returns each file_id with its name, MIME type, size, status, and expiry.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [],
  },
  delete_file: {
    defaultTitle: "Delete a file",
    defaultDescription:
      "Delete a single uploaded file. Only files uploaded in the current chat session can be deleted. Pass the composite file_id from ingest_urls / list_files.",
    defaultAnnotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "file_id",
        type: "string",
        required: true,
        description: "file_id from ingest_urls / list_files.",
      },
    ],
  },
  file_workbench_inspect_table: {
    defaultTitle: "Inspect table schema",
    defaultDescription:
      "Inspect a tabular file (csv/xlsx/parquet) uploaded in this session. Returns column names + types, row count, and up to 5 sample rows.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "file_id",
        type: "string",
        required: true,
        description: "file_id from ingest_urls / list_files.",
      },
      {
        name: "sheet",
        type: "string",
        required: false,
        description: "Optional sheet name (xlsx only).",
      },
    ],
  },
  file_workbench_assert_table: {
    defaultTitle: "Verify table invariants",
    defaultDescription:
      "Verify declared invariants over a tabular file (csv/xlsx/parquet). Each check is a DuckDB SELECT against the alias `t` whose first cell must be boolean true; all checks run and the result reports pass/fail per check with the failing value.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    params: [
      {
        name: "file_id",
        type: "string",
        required: true,
        description: "file_id from ingest_urls / list_files. Composite '{name}#{uuid}'.",
      },
      {
        name: "checks",
        type: "object[]",
        required: true,
        description:
          "Invariants to verify (1-20): { name, sql } where sql's first cell must be boolean true.",
      },
      {
        name: "sheet",
        type: "string",
        required: false,
        description: "Optional sheet name (xlsx only). Defaults to the first sheet.",
      },
    ],
  },
  file_workbench_query_table: {
    defaultTitle: "Query table with SQL",
    defaultDescription:
      "Run a SQL query against a tabular file (csv/xlsx/parquet) uploaded in this session. The file is exposed as the table alias `t`. DuckDB SQL dialect.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    params: [
      {
        name: "file_id",
        type: "string",
        required: true,
        description: "file_id from ingest_urls / list_files.",
      },
      {
        name: "sql",
        type: "string",
        required: true,
        description: "DuckDB SQL. Reference the data via the alias `t`.",
      },
      {
        name: "sheet",
        type: "string",
        required: false,
        description: "Optional sheet name (xlsx only).",
      },
    ],
  },
  list_datasets: {
    defaultTitle: "List datasets",
    defaultDescription:
      "List the tabular datasets (csv/xlsx/parquet files) available in this knowledge base, with sheet names and row/column counts.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "name_contains",
        type: "string",
        required: false,
        description: "Only datasets whose file name contains this substring (case-insensitive).",
      },
    ],
  },
  inspect_dataset: {
    defaultTitle: "Inspect dataset schema",
    defaultDescription:
      "Inspect a tabular dataset (csv/xlsx/parquet) in this knowledge base. Returns column names + types, row count, and up to 5 sample rows.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "file_id",
        type: "string",
        required: true,
        description: "file_id from list_datasets.",
      },
      {
        name: "sheet",
        type: "string",
        required: false,
        description: "Optional sheet name (xlsx only).",
      },
    ],
  },
  query_dataset: {
    defaultTitle: "Query dataset with SQL",
    defaultDescription:
      "Run a SQL query against a tabular dataset (csv/xlsx/parquet) in this knowledge base. The dataset is exposed as the table alias `t`. DuckDB SQL dialect.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    params: [
      {
        name: "file_id",
        type: "string",
        required: true,
        description: "file_id from list_datasets.",
      },
      {
        name: "sql",
        type: "string",
        required: true,
        description: "DuckDB SQL. Reference the data via the alias `t`.",
      },
      {
        name: "sheet",
        type: "string",
        required: false,
        description: "Optional sheet name (xlsx only).",
      },
    ],
  },
  assert_dataset: {
    defaultTitle: "Verify dataset invariants",
    defaultDescription:
      "Verify declared invariants over a tabular dataset (csv/xlsx/parquet) in this knowledge base. Each check is a DuckDB SELECT against the alias `t` whose first cell must be boolean true; all checks run and the result reports pass/fail per check with the failing value.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    params: [
      {
        name: "file_id",
        type: "string",
        required: true,
        description: "file_id from list_datasets. Composite '{name}#{uuid}'.",
      },
      {
        name: "checks",
        type: "object[]",
        required: true,
        description:
          "Invariants to verify (1-20): { name, sql } where sql's first cell must be boolean true.",
      },
      {
        name: "sheet",
        type: "string",
        required: false,
        description: "Optional sheet name (xlsx only). Defaults to the first sheet.",
      },
    ],
  },
};

/**
 * How a tool kind projects onto the OpenAPI/REST surface (the OpenWebUI
 * tool-server projection). Single source of truth for the `restProjection` flag
 * the registry stamps onto every `ToolDefinition`.
 *
 *   - `"session"` — `file_workbench_*` (matched by prefix). Stateful multi-call
 *     flow keyed on a session id (ingest → qa/summarize). Projects only on
 *     `api_key` servers, with the session derived from OpenWebUI's per-chat
 *     `X-Session-Id` header (see `src/lib/mcp/rest-projection.ts`).
 *   - `"excluded"` — never projected:
 *       · `ask_user` — needs server→client elicitation; OpenWebUI restricts
 *         interactive prompts to native Python tools, impossible over OpenAPI.
 *       · `management_op` — the privileged, mutating operator control plane;
 *         kept off the lower-trust REST transport.
 *       · `deep_retrieve` / `overview` — a **curation** choice (heavy multi-hop
 *         loops that emit `notifications/progress`); revisitable once a
 *         streaming-OpenAPI transport carries progress, not a hard limit.
 *   - `"stateless"` — everything else (`search_knowledge`, `grounding`,
 *     browse/get, recent changes, e-services, feeds): pure request/response.
 */
const REST_EXCLUDED_TOOL_KINDS: ReadonlySet<string> = new Set([
  "ask_user",
  "deep_retrieve",
  "overview",
  "deep_research",
  "management_op",
]);

export function restProjectionForKind(kind: string): "stateless" | "session" | "excluded" {
  // The canonical session set — covers the renamed shared plumbing
  // (ingest_url/list_files/delete_file) that no longer carries the
  // file_workbench_ prefix.
  if (isSessionScopedToolKind(kind)) return "session";
  if (REST_EXCLUDED_TOOL_KINDS.has(kind)) return "excluded";
  return "stateless";
}

/**
 * Does this tool kind take a `url` / `urls` input? Used by the playground to
 * decide whether to offer the generic "stage a file → temp URL" affordance —
 * any server whose tools consume a URL can use a staged `/api/uploads/{id}`
 * URL, not just file-workbench.
 */
export function toolKindAcceptsUrlInput(kind: string): boolean {
  return Boolean(
    TOOL_KIND_METADATA[kind]?.params.some((p) => p.name === "url" || p.name === "urls"),
  );
}
