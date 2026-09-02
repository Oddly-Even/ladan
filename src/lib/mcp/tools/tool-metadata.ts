import { z } from "zod";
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
  describe_scope: {
    defaultTitle: "What I can help with",
    defaultDescription:
      "Describe what this assistant can help with: lists every knowledge space it can search, with a plain-language description of what each covers, example questions to try, document count, content types, how recently the content was updated, and any structured datasets it can query (each dataset's name and columns). Call this when the user asks what you can do, what you know about, whether you can answer questions on some broad area, or how up to date your knowledge is. Present the result in the user's language — one short sentence per knowledge space plus a few example questions; when a space has datasets, name them and the columns they hold. Describe only what is listed: do not claim to cover an entire external source, database, or topic when only specific datasets or documents are present. Do not dump the raw JSON. Takes no input.",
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
      "Ingest documents and data files — PDF, DOCX, Markdown, plain text, CSV, XLSX — from URLs, including the signed URLs the host provides for attached files. Returns a file_id per URL usable by follow-up tools in the same session: qa/summarize for documents, inspect_table/query_table for tabular files.",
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
        description: "URLs to ingest (signed host URLs or self-URLs). Up to 20 per call.",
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
      "Inspect a tabular file (csv/xlsx) uploaded in this session. Returns column names + types, row count, and up to 5 sample rows.",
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
      "Verify declared invariants over a tabular file (csv/xlsx). Each check is a DuckDB SELECT against the alias `t` whose first cell must be boolean true; all checks run and the result reports pass/fail per check with the failing value.",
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
      "Run a SQL query against a tabular file (csv/xlsx) uploaded in this session. The file is exposed as the table alias `t`. DuckDB SQL dialect.",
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
      "List the tabular datasets (csv/xlsx files) available in this knowledge base, with sheet names and row/column counts.",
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
      "Inspect a tabular dataset (csv/xlsx) in this knowledge base. Returns column names + types, row count, and up to 5 sample rows.",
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
      "Run a SQL query against a tabular dataset (csv/xlsx) in this knowledge base. The dataset is exposed as the table alias `t`. DuckDB SQL dialect.",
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
      "Verify declared invariants over a tabular dataset (csv/xlsx) in this knowledge base. Each check is a DuckDB SELECT against the alias `t` whose first cell must be boolean true; all checks run and the result reports pass/fail per check with the failing value.",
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
  browse_documents: {
    defaultTitle: "Browse documents",
    defaultDescription:
      "Enumerate and navigate documents in this knowledge base by metadata — NOT a relevance search. Use it to list documents, COUNT how many match, or page through them. Optional filters: `query` (Swedish full-text; a document matches when any of its passages match), `title_contains` (case-insensitive substring of the title), `date_from`/`date_to` (content-date bounds, ISO-8601), and `types`. Returns `total_count` (the size of the WHOLE matching set, for answering 'how many'), `has_more`, and a page of records (title, url, type, effective_date, changed_at), newest content first. For ranked answers to a topical question use search_knowledge instead; to read one document in full use get_document.",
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
        required: false,
        description:
          "Optional full-text term (Swedish). A document is included if any of its passages match. Counts and lists every match — use this to answer 'how many documents mention X' or 'list all documents about X'.",
      },
      {
        name: "title_contains",
        type: "string",
        required: false,
        description: "Only documents whose title contains this substring (case-insensitive).",
      },
      {
        name: "types",
        type: "enum[]",
        required: false,
        description:
          "Restrict to these source types (`e_service`, `web_page`, `file`, `document`, `feed_entry`, `curated`). Narrows within any operator-configured ceiling.",
      },
      {
        name: "date_from",
        type: "string",
        required: false,
        description: "Only documents with a content date on/after this ISO-8601 date or datetime.",
      },
      {
        name: "date_to",
        type: "string",
        required: false,
        description: "Only documents with a content date on/before this ISO-8601 date or datetime.",
      },
      {
        name: "path_prefix",
        type: "string[]",
        required: false,
        description:
          'Navigate the folder tree (hierarchical push sources). Pass a folder path (ancestor chain, root-first), e.g. ["Shared Documents","HR"], to scope to that subtree. `folders` then lists the immediate subfolders under it (with recursive document counts) and `documents` lists every matching document in the subtree. Omit to browse from the root: `folders` returns the top-level folders, `documents` enumerates all matches.',
      },
      {
        name: "limit",
        type: "integer",
        required: false,
        description: "Maximum number of records to return (1-50, default 20).",
      },
      {
        name: "offset",
        type: "integer",
        required: false,
        description: "Number of records to skip, for paging through the matching set.",
      },
    ],
  },
  get_document: {
    defaultTitle: "Get document",
    defaultDescription:
      "Fetch ONE document in full by its exact `document_id` (from browse_documents / search_knowledge results) or its `url`. Returns the document's full text plus metadata (title, url, type, dates). Provide exactly one of `document_id` or `url`. This is an exact lookup, not a search — to find documents use browse_documents (enumerate/count) or search_knowledge (ranked relevance) first, then fetch the one you want here.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "document_id",
        type: "string",
        required: false,
        description: "The document's id (as returned by browse_documents / search_knowledge).",
      },
      {
        name: "url",
        type: "string",
        required: false,
        description: "The document's canonical URL (exact match). Use for crawled pages.",
      },
    ],
  },
  list_recent_changes: {
    defaultTitle: "Recent changes",
    defaultDescription:
      "List documents recently added or changed in this knowledge base — the 'what's new' / omvärldsbevakning feed. Returns newly indexed (`new`) and re-indexed (`updated`) documents within the last `window_days`, ordered by when the change was observed (newest first), as structured records (title, url, type, change_type, dates). This is a chronological change listing, NOT a search: it takes no query. To find recent content ABOUT a specific topic, use search_knowledge with sort=recency instead.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "window_days",
        type: "integer",
        required: false,
        description: "How many days back to look (1-365, default 7).",
      },
      {
        name: "change_type",
        type: "enum",
        required: false,
        description:
          "Which changes to include. `new`: documents first indexed in the window. `updated`: existing documents whose content changed in the window. `any` (default): both.",
      },
      {
        name: "limit",
        type: "integer",
        required: false,
        description: "Maximum number of records to return (1-50, default 20).",
      },
    ],
  },
  overview: {
    defaultTitle: "Topic overview",
    defaultDescription:
      "Build a concise, cited situational overview ('lägesbild') of a topic by synthesizing across many sources in this knowledge base — for 'give me the overall picture of X' questions that no single passage answers. Returns FINISHED prose with inline [n] citations, not passages. Slower and more costly than a search (it reads and summarizes many sources), so use it for genuine overview/synthesis questions; for a specific fact use search_knowledge, and to enumerate or count documents use browse_documents. Optionally bound by date to get 'the picture on X over <period>'. The answer is a text block; structuredContent carries the citations.",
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
        description: "The topic to build an overview of, in natural language.",
      },
      {
        name: "top_k",
        type: "integer",
        required: false,
        description:
          "How many sources to synthesize across (1-20, default 8). More sources = broader but slower.",
      },
      {
        name: "filters",
        type: "object",
        required: false,
        description: "Optional metadata filters applied before synthesis.",
      },
    ],
  },
  search_eservices: {
    defaultTitle: "Search e-services",
    defaultDescription:
      "Search a municipality's catalog of digital e-services (Nordic Peak / Open ePlatform). Returns the top matches as structured records — name, description, category, login flag, provider, and click-through URL — for the LLM to summarise or link to.",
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
          "Natural-language description of the service the user is looking for. Examples: 'ansök om bygglov', 'snöröjning', 'förskoleplats'. (1-512 chars)",
      },
      {
        name: "top_k",
        type: "integer",
        required: false,
        description: "Number of e-services to return (1-25, default 5)",
      },
    ],
  },
  search_feeds: {
    defaultTitle: "Search feeds",
    defaultDescription:
      "Search RSS/Atom feed entries in this knowledge base. Provide a `query` for topical search, or omit it to list the most recent entries. Filter by publish date (`since`/`until`, ISO-8601) or `category`. Returns structured records — title, link, published date, author, categories, source feed, and a snippet.",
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
        required: false,
        description:
          "Topic to search for across feed entries. Omit to list the latest entries by publish date.",
      },
      {
        name: "sort",
        type: "enum",
        required: false,
        description:
          "Ordering. Defaults to `relevance` when `query` is set, else `recent` (newest first). Set `recent` with a `query` to get topical matches ordered by date.",
      },
      {
        name: "since",
        type: "string",
        required: false,
        description: "Only entries published on/after this ISO-8601 date or datetime.",
      },
      {
        name: "until",
        type: "string",
        required: false,
        description: "Only entries published on/before this ISO-8601 date or datetime.",
      },
      {
        name: "category",
        type: "string",
        required: false,
        description: "Only entries tagged with this feed category (exact match).",
      },
      {
        name: "top_k",
        type: "integer",
        required: false,
        description: "Number of entries to return (1-50).",
      },
    ],
  },
  search_dataportal: {
    defaultTitle: "Search Sveriges dataportal",
    defaultDescription:
      "Search Sveriges dataportal (dataportal.se), Sweden's national open-data portal, for datasets, APIs (data services), and dataset series. Supports the portal's full filter set: publisher, publisher type, theme, format, license, update frequency, HVD category, access rights, national basic data, specification conformance, APIs-only, series-only, and series membership. Multiple values within one filter OR together; different filters AND. Returns {total, offset, limit, has_more, results}; paginate with limit/offset. Each hit carries context_id and entry_id for get_dataportal_dataset. With include_facets, a `facets` object is added — use it to discover what filter values exist before filtering.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    params: [
      {
        name: "query",
        type: "string",
        required: false,
        description:
          "Free-text search over titles, descriptions, and keywords. Omit to list everything.",
      },
      {
        name: "resource_types",
        type: "enum[]",
        required: false,
        description: "Restrict to dataset / data_service / dataset_series. Default: all three.",
      },
      {
        name: "publishers",
        type: "string[]",
        required: false,
        description:
          "Publishers: 10-digit Swedish organisation numbers (no hyphen, e.g. 2120002411 for Sundsvalls kommun) and/or publisher URIs from find_dataportal_organisations or the publisher facet.",
      },
      {
        name: "publisher_types",
        type: "string[]",
        required: false,
        description:
          "Publisher types: NationalAuthority, RegionalAuthority, LocalAuthority (kommun), Academia-ScientificOrganisation, NonGovernmentalOrganisation, NonProfitOrganisation, Company — or full adms publishertype IRIs.",
      },
      {
        name: "themes",
        type: "string[]",
        required: false,
        description:
          "EU data-theme codes: AGRI, ECON, EDUC, ENER, ENVI, GOVE, HEAL, INTR, JUST, REGI, SOCI, TECH, TRAN — or full data-theme IRIs.",
      },
      {
        name: "formats",
        type: "string[]",
        required: false,
        description: 'Distribution formats, e.g. "text/csv" or "application/json".',
      },
      {
        name: "licenses",
        type: "string[]",
        required: false,
        description:
          'License IRIs, e.g. "http://creativecommons.org/publicdomain/zero/1.0/" (CC0). Discover values via the license facet.',
      },
      {
        name: "frequencies",
        type: "string[]",
        required: false,
        description:
          "Update frequencies, EU frequency codes: ANNUAL, ANNUAL_2, BIWEEKLY, CONT, DAILY, IRREG, MONTHLY, NEVER, OTHER, QUARTERLY, UNKNOWN, UPDATE_CONT, WEEKLY — or full frequency IRIs.",
      },
      {
        name: "hvd_categories",
        type: "string[]",
        required: false,
        description:
          "EU high-value-dataset categories: geospatial, statistics, meteorological, mobility, companies, earth_observation — or full data.europa.eu/bna IRIs.",
      },
      {
        name: "access_rights",
        type: "enum[]",
        required: false,
        description:
          "Access-rights filter. public = open data; non_public and restricted are protected.",
      },
      {
        name: "national_basic_data",
        type: "boolean",
        required: false,
        description: 'Only Swedish national basic data ("nationella grunddata").',
      },
      {
        name: "conforms_to_spec",
        type: "boolean",
        required: false,
        description: "Only entries declaring conformance to a specification (dcterms:conformsTo).",
      },
      {
        name: "apis_only",
        type: "boolean",
        required: false,
        description: "Only APIs: standalone data services plus datasets served by one.",
      },
      {
        name: "series_only",
        type: "boolean",
        required: false,
        description: "Only dataset series.",
      },
      {
        name: "in_series",
        type: "string",
        required: false,
        description: "List the member datasets of one series, by the series hit's resource_uri.",
      },
      {
        name: "sort",
        type: "enum",
        required: false,
        description:
          "Sort order: relevance (default), or by the portal entry's last-modified time (modified_desc / modified_asc).",
      },
      {
        name: "limit",
        type: "integer",
        required: false,
        description: "Hits to return (1-100, default 10).",
      },
      {
        name: "offset",
        type: "integer",
        required: false,
        description: "Hits to skip, for pagination.",
      },
      {
        name: "include_facets",
        type: "boolean",
        required: false,
        description:
          "Adds `facets`: for each dimension (publisher, publisher_type, theme, format, license, frequency, hvd_category, access_rights), {values: [{value, label?, count}], total_values}. `count` is the hit count under the current filters; `value` is the exact string the matching plural filter input accepts (e.g. facets.theme values go into `themes`); publisher and hvd_category values carry a human-readable `label`. Only the top values are listed — total_values is the full count; use find_dataportal_organisations to search beyond the publisher facet's cap. A dimension you filtered on still lists its alternatives, so facets work for narrowing AND switching filters.",
      },
    ],
  },
  get_dataportal_dataset: {
    defaultTitle: "Get dataset from Sveriges dataportal",
    defaultDescription:
      "Fetch one dataset, API, or dataset series from Sveriges dataportal by the context_id and entry_id returned by search_dataportal. Returns the full metadata as JSON: structured distributions with download/API URLs and API documentation links, plus every RDF property on the entry (title, description, publisher, contact point, spatial/temporal coverage, ...).",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    params: [
      {
        name: "context_id",
        type: "string",
        required: true,
        description: "EntryStore context id from a search_dataportal hit.",
      },
      {
        name: "entry_id",
        type: "string",
        required: true,
        description: "EntryStore entry id from a search_dataportal hit.",
      },
    ],
  },
  find_dataportal_organisations: {
    defaultTitle: "Find organisations on Sveriges dataportal",
    defaultDescription:
      "Look up publisher organisations on Sveriges dataportal by name fragment or organisation number (autocomplete). Returns each organisation's name, publisher URI, 10-digit organisation number, and published dataset/API count. Use the uri or org_number with search_dataportal's publishers filter. Omit the query to list every publisher, ordered by dataset count.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    params: [
      {
        name: "query",
        type: "string",
        required: false,
        description:
          'Name fragment (case-insensitive, e.g. "sundsvall") or 10-digit organisation number. Omit to list all publishers.',
      },
      {
        name: "limit",
        type: "integer",
        required: false,
        description: "Organisations to return (1-100, default 20).",
      },
      {
        name: "offset",
        type: "integer",
        required: false,
        description: "Organisations to skip, for pagination.",
      },
    ],
  },
  ingest_collection_file: {
    defaultTitle: "Add documents to the knowledge base",
    defaultDescription:
      "Add documents to the knowledge base PERMANENTLY by ingesting files from URLs, including the signed URLs the host provides for attached files — PDF, DOCX, Markdown, plain text, CSV, XLSX. Use this when the user wants to save attached/linked files into the knowledge collection so they become searchable later (not just for this chat). Each file is fetched server-side, stored, and indexed; it then shows up in search_knowledge. Returns a status per URL. Multiple URLs ingest in parallel; bytes never travel over the tool — only URLs do.",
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
        description:
          "URLs of files to add to the knowledge base (signed host URLs for attached files work). Up to 20 per call. Order is preserved in the response.",
      },
      {
        name: "collection",
        type: "string",
        required: false,
        description:
          "Target collection slug. Optional when this tool exposes exactly one collection (the common case); required to disambiguate when it spans several.",
      },
    ],
  },
  ask_user: {
    defaultTitle: "Ask the user a multiple-choice question",
    defaultDescription:
      "Ask the user ONE multiple-choice question when you need their input to proceed — to disambiguate an unclear request, confirm before acting, or have them choose among options when the search results span unrelated topics. Provide the question and 1–8 options (a single option, with allowOther false, confirms the only valid value); the user's pick is returned to you. Prefer this over guessing. Elicitation-capable clients render a native form; MCP Apps hosts render an interactive card; other hosts show the question and options as text.",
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
        description: "The single question to ask the user.",
      },
      {
        name: "options",
        type: "object[]",
        required: true,
        description:
          "The 1–8 choices to present to the user. Use a single option (with allowOther false) to confirm the only valid value — e.g. the one entity the data covers — rather than padding the list with a filler choice.",
      },
      {
        name: "allowOther",
        type: "boolean",
        required: false,
        description:
          "Show a free-text field so the user can answer with something not in the list. Set to FALSE when your options are already the COMPLETE set of valid answers — e.g. the only values present in the data — and do not add a catch-all 'other'/'different' option: there is nothing else you could resolve, so an escape field would only invite an unanswerable answer.",
      },
      {
        name: "selected",
        type: "string",
        required: false,
        description:
          "Internal: the user's chosen value. The widget sets this when it re-invokes the tool; do not set it on the first call.",
      },
    ],
  },
  create_chart: {
    defaultTitle: "Render a chart",
    defaultDescription:
      "Render a chart (bar, line, pie, or scatter) from data you supply — use it whenever a visual would communicate numbers better than prose: comparisons, trends, distributions. The data comes from YOUR input, so you can chart anything you have assembled in this conversation, including numbers from multiple documents or tools. Pass labels plus 1–8 series with one value per label. Hosts that support MCP Apps render an interactive chart; other hosts get the data as a markdown table.",
    defaultAnnotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    params: [
      {
        name: "type",
        type: "string",
        required: true,
        description:
          "Chart type: bar (compare categories), line (trend over an ordered axis), pie (parts of one whole, max 12 slices, single series), scatter (numeric x/y relation).",
      },
      {
        name: "labels",
        type: "string[]",
        required: true,
        description: "Category / x-axis labels, one per data point (1–100).",
      },
      {
        name: "series",
        type: "object[]",
        required: true,
        description:
          "1–8 data series, each { name?, values: number[] } with exactly one value per label.",
      },
      {
        name: "title",
        type: "string",
        required: false,
        description: "Chart title.",
      },
      {
        name: "x_label",
        type: "string",
        required: false,
        description: "X-axis label.",
      },
      {
        name: "y_label",
        type: "string",
        required: false,
        description: "Y-axis label.",
      },
      {
        name: "stacked",
        type: "boolean",
        required: false,
        description: "Bar only: stack the series instead of grouping.",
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

/**
 * Derive the operator-UI params table from a tool's Zod input shape — the same
 * `Record<string, ZodTypeAny>` a tool registers. The hand-written `params` above
 * cover the fixed tool *kinds*; per-op tools (management/openwebui, hundreds of
 * them) can't live in a kind-keyed catalog, so the card derives their params
 * straight from the op's schema instead. Produces the same `ToolParamMeta`
 * shape: field name, a JSON-schema type label, required flag, and `.describe()`
 * text. Field order follows the shape's declaration order.
 */
export function paramsFromZodShape(shape: Record<string, z.ZodTypeAny>): ToolParamMeta[] {
  const keys = Object.keys(shape);
  if (keys.length === 0) return [];
  let json: Record<string, unknown>;
  try {
    json = z.toJSONSchema(z.object(shape), { io: "input", unrepresentable: "any" }) as Record<
      string,
      unknown
    >;
  } catch {
    // A shape Zod can't project (exotic refinement) — still list the names so
    // the card shows the fields rather than a misleading "no inputs".
    return keys.map((name) => ({ name, type: "unknown", required: false, description: "" }));
  }
  const properties = (json.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = new Set((json.required as string[] | undefined) ?? []);
  return keys.map((name) => {
    const prop = properties[name] ?? {};
    return {
      name,
      type: jsonSchemaTypeLabel(prop),
      required: required.has(name),
      description: typeof prop.description === "string" ? prop.description : "",
    };
  });
}

/** Compact, params-table-friendly type label for one JSON-schema property. */
function jsonSchemaTypeLabel(prop: Record<string, unknown>): string {
  if (Array.isArray(prop.enum)) return "enum";
  const t = prop.type;
  if (t === "array")
    return `${jsonSchemaTypeLabel((prop.items ?? {}) as Record<string, unknown>)}[]`;
  if (Array.isArray(t)) {
    const nonNull = (t as string[]).filter((x) => x !== "null");
    return nonNull.length > 0 ? nonNull.join("|") : "unknown";
  }
  if (typeof t === "string") return t;
  // Nullable / union fields project as `anyOf` (Zod 4 renders `.nullable()` this
  // way) — drop the `null` branch and label the real type(s).
  const variants = (prop.anyOf ?? prop.oneOf) as Record<string, unknown>[] | undefined;
  if (Array.isArray(variants)) {
    const real = variants.filter((v) => v.type !== "null");
    if (real.length === 0) return "unknown";
    return real.map(jsonSchemaTypeLabel).join("|");
  }
  return "unknown";
}
