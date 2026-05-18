import { sql } from "drizzle-orm";
import {
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * `bytea` column type — Postgres binary string. Drizzle doesn't ship one
 * out of the box; this `customType` wraps it so we get `Buffer`-typed
 * reads/writes for content hashes, AES-GCM ciphertext, etc.
 */
const bytea = customType<{ data: Buffer; notNull: false; default: false }>({
  dataType() {
    return "bytea";
  },
});

// ---------------------------------------------------------------------------
// Provider credentials & embedding models
// ---------------------------------------------------------------------------

export const providerCredential = pgTable(
  "provider_credential",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind", {
      enum: ["openai", "anthropic", "openai-compatible"],
    }).notNull(),
    label: text("label").notNull(),
    baseUrl: text("base_url"),
    apiKeyEncrypted: bytea("api_key_encrypted").notNull(),
    apiKeyPreview: text("api_key_preview").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("provider_credential_kind_label_uq").on(t.kind, t.label)],
);

export const embeddingModel = pgTable(
  "embedding_model",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    providerCredentialId: uuid("provider_credential_id")
      .references(() => providerCredential.id)
      .notNull(),
    modelName: text("model_name").notNull(),
    dim: integer("dim").notNull(),
    /**
     * Per-model chunking config. Stored in **tokens** (cl100k_base), not
     * characters — so Swedish text and English text get equivalent
     * semantic-density chunks. Operator can override per model when
     * registering; defaults are reasonable for most modern embedding
     * models with ≥2k token context (text-embedding-3-small, nomic, BGE).
     */
    chunkSize: integer("chunk_size").notNull().default(512),
    chunkOverlap: integer("chunk_overlap").notNull().default(64),
    /**
     * Required prefixes for some model families. e5: "passage: " / "query: ",
     * nomic-embed-text: "search_document: " / "search_query: ", Snowflake
     * Arctic: empty / "Represent this sentence for searching relevant
     * passages: ", OpenAI / BGE-non-icl: both empty. Without the right
     * prefix, retrieval quality silently collapses on the affected models.
     * Stored as raw strings so the operator can paste exactly what their
     * model card prescribes.
     */
    passagePrefix: text("passage_prefix").notNull().default(""),
    queryPrefix: text("query_prefix").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("embedding_model_provider_model_uq").on(t.providerCredentialId, t.modelName)],
);

/**
 * Chat/completion model registry — the LLM counterpart to `embedding_model`.
 * Each row pins a (provider credential, wire-level model id) pair under a
 * human-readable name. Templates reference completion models by id (via the
 * `completion_model_single` parameter type) so operators pick from a
 * dropdown instead of typing UUIDs + model strings by hand.
 *
 * Sampling params (temperature, top_p, max_tokens, system prompts) are
 * deliberately NOT stored here — they belong to the caller (qa graph,
 * summarize graph, future tools) so a single model row can drive many
 * different prompt strategies. If per-row defaults become useful later,
 * they're additive columns.
 */
export const completionModel = pgTable(
  "completion_model",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    providerCredentialId: uuid("provider_credential_id")
      .references(() => providerCredential.id)
      .notNull(),
    /** Wire-level model id, e.g. `gpt-4o-mini`, `claude-3-5-sonnet-latest`, `meta-llama/Llama-3.1-8B-Instruct`. */
    modelName: text("model_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("completion_model_provider_model_uq").on(t.providerCredentialId, t.modelName),
  ],
);

// ---------------------------------------------------------------------------
// Collections & sources
// ---------------------------------------------------------------------------

/**
 * A Collection is a logical grouping of CrawlSources (via `collection_source`)
 * with a pinned embedding model. It owns crawled content but does NOT own an
 * MCP endpoint — those live on `mcp_server` rows independently, and one or
 * more `mcp_server_tool` rows can target a Collection. This decoupling lets a
 * single MCP server expose multiple tools (e.g., one `search_knowledge` per
 * Collection) or no Collection-bound tools at all (a future map-reduce tool
 * over an uploaded document, etc.).
 */
export const collection = pgTable("collection", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  embeddingModelId: uuid("embedding_model_id")
    .references(() => embeddingModel.id)
    .notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * MCP server: a separately-addressable endpoint with its own bearer token
 * and tool list. Slug is part of the URL: `/mcp/{slug}`.
 *
 * Two flavors of server coexist:
 *  - **Template-backed** (recommended): `templateId` references a code-defined
 *    template in `src/mcp-templates/`; `parameterValues` carries the operator's
 *    answers to the template's parameter prompts. Tools are materialized on
 *    every request from `template.materialize(parameterValues)` — no rows in
 *    `mcp_server_tool`.
 *  - **Legacy / freeform**: `templateId` is null; tools live as
 *    `mcp_server_tool` rows that the operator manages directly from the UI.
 *    Kept for backwards-compat with servers created before templates landed.
 */
export const mcpServer = pgTable("mcp_server", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  mcpTokenHash: text("mcp_token_hash").notNull(),
  mcpTokenPreview: text("mcp_token_preview").notNull(),
  /** Template id (e.g. "knowledge") — null for legacy/freeform servers. */
  templateId: text("template_id"),
  /**
   * Operator-supplied values for the template's declared parameters. Shape
   * is template-dependent; validated against the template's parameter schema
   * at write time. Secrets are encrypted via `encryptString` before storage.
   */
  parameterValues: jsonb("parameter_values").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One tool exposed by an MCP server. `toolKind` is the implementation
 * (Phase 1: only `search_knowledge`); `toolName` is the wire-format name
 * that the MCP client sees in `tools/list`. Same kind can appear multiple
 * times on one server with different names + configs (e.g. two
 * search_knowledge instances pointing at different Collections).
 *
 * `config` is a per-kind JSON blob — `search_knowledge` requires
 * `{ collectionId }`; future kinds will validate their own shapes at
 * write time.
 */
export const mcpServerTool = pgTable(
  "mcp_server_tool",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mcpServerId: uuid("mcp_server_id")
      .references(() => mcpServer.id, { onDelete: "cascade" })
      .notNull(),
    toolKind: text("tool_kind").notNull(),
    toolName: text("tool_name").notNull(),
    /**
     * What the MCP client sees in `tools/list` and what LLMs read to decide
     * whether to invoke this tool. Critical when one MCP server exposes
     * multiple instances of the same kind (e.g., several `search_knowledge`
     * tools pointing at different Collections) — without per-instance
     * descriptions, the LLM has only the wire name to disambiguate.
     * Empty string ⇒ fall back to the kind's hardcoded default.
     */
    description: text("description").notNull().default(""),
    config: jsonb("config").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("mcp_server_tool_name_uq").on(t.mcpServerId, t.toolName)],
);

export const crawlSource = pgTable("crawl_source", {
  id: uuid("id").primaryKey().defaultRandom(),
  url: text("url").notNull(),
  crawlType: text("crawl_type", { enum: ["crawl", "sitemap"] }).notNull(),
  depth: integer("depth").notNull(),
  httpAuthUser: text("http_auth_user"),
  httpAuthPassEncrypted: bytea("http_auth_pass_encrypted"),
  updateIntervalMinutes: integer("update_interval_minutes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const collectionSource = pgTable(
  "collection_source",
  {
    collectionId: uuid("collection_id")
      .references(() => collection.id, { onDelete: "cascade" })
      .notNull(),
    crawlSourceId: uuid("crawl_source_id")
      .references(() => crawlSource.id, { onDelete: "cascade" })
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.collectionId, t.crawlSourceId] })],
);

export const crawlRun = pgTable("crawl_run", {
  id: uuid("id").primaryKey().defaultRandom(),
  crawlSourceId: uuid("crawl_source_id")
    .references(() => crawlSource.id, { onDelete: "cascade" })
    .notNull(),
  status: text("status", {
    enum: ["queued", "running", "completed", "failed"],
  }).notNull(),
  pagesCount: integer("pages_count").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  terminationReason: text("termination_reason"),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Crawled content (text only — embeddings live in per-dim tables)
// ---------------------------------------------------------------------------

export const page = pgTable("page", {
  id: uuid("id").primaryKey().defaultRandom(),
  url: text("url").notNull().unique(),
  contentHash: bytea("content_hash").notNull(),
  title: text("title"),
  rawText: text("raw_text").notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  sourceCrawlSourceId: uuid("source_crawl_source_id")
    .references(() => crawlSource.id, { onDelete: "cascade" })
    .notNull(),
});

/**
 * Operator-uploaded file persisted to S3-compatible object storage. Metadata
 * + extracted markdown live here; chunks land in `chunk` (with
 * `uploadedFileId` set instead of `pageId`); embeddings reuse the same
 * `chunk_embedding_{dim}` tables crawl content uses. Search merges both
 * sources in `searchKnowledge`.
 *
 * Three ownership modes (enforced by `uploaded_file_ownership_xor` CHECK):
 *   - **Collection-owned, permanent**: `collectionId` set; the other MCP
 *     columns NULL. Created via the operator UI / REST file endpoints.
 *   - **MCP session-scoped, ephemeral**: `mcpServerId` + `mcpSessionId` +
 *     `expiresAt` set; `collectionId` NULL. Created via the `file-workbench`
 *     template's REST upload endpoint with an `Mcp-Session-Id` header,
 *     scoped to that chat session, purged automatically by the cleanup job.
 *   - **MCP host-scoped, permanent**: `mcpServerId` set; `mcpSessionId` +
 *     `expiresAt` + `collectionId` NULL. Created via the same REST endpoint
 *     WITHOUT a session header — the file outlives any single chat session
 *     (storage-less hosts like eneo persist the file URL and reference it
 *     across many chats). Visible to qa/summarize from any session under
 *     the same `mcpServerId`.
 */
export const uploadedFile = pgTable(
  "uploaded_file",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    collectionId: uuid("collection_id").references(() => collection.id, {
      onDelete: "cascade",
    }),
    /** Set ⇔ this row is MCP-owned (uploaded via /api/mcp/{slug}/files). */
    mcpServerId: uuid("mcp_server_id").references(() => mcpServer.id, {
      onDelete: "cascade",
    }),
    /** Client-supplied `Mcp-Session-Id` header value. Opaque scoping label. */
    mcpSessionId: text("mcp_session_id"),
    name: text("name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    status: text("status", { enum: ["queued", "processing", "ready", "failed"] }).notNull(),
    error: text("error"),
    /**
     * Resolved from collection.embedding_model_id at upload time. Stored
     * explicitly so a later Collection-level swap doesn't make existing files
     * mysteriously unreachable — they keep their original model.
     */
    embeddingModelId: uuid("embedding_model_id")
      .references(() => embeddingModel.id)
      .notNull(),
    pageCount: integer("page_count"),
    storageKey: text("storage_key").notNull(),
    extractedMarkdown: text("extracted_markdown"),
    contentHash: bytea("content_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    /** Set ⇔ MCP-owned. Cleanup job purges rows past this timestamp. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /**
     * Populated by the tabular ingest path (csv / xlsx) instead of chunks +
     * embeddings. Cached sheet/column/type info for the `inspect_table` tool
     * (no need to re-parse the CSV on every call); `sheetStorageKey` points
     * the `query_table` tool at the CSV blob DuckDB reads. `sampleRows` are
     * capped at 5 — enough for the LLM to see the data shape, small enough
     * to keep the jsonb column bounded. Null for non-tabular files (the
     * chunk/embed pipeline).
     */
    tabularMetadata: jsonb("tabular_metadata").$type<{
      kind: "csv" | "xlsx";
      sheets: Array<{
        name: string;
        columns: Array<{ name: string; type: string }>;
        rowCount: number;
        sheetStorageKey: string;
        sampleRows: Array<Record<string, unknown>>;
      }>;
    }>(),
  },
  (t) => [
    index("uploaded_file_mcp_session_idx").on(t.mcpServerId, t.mcpSessionId),
    index("uploaded_file_expires_at_idx").on(t.expiresAt),
    check(
      "uploaded_file_ownership_xor",
      sql`(${t.collectionId} IS NOT NULL AND ${t.mcpServerId} IS NULL AND ${t.mcpSessionId} IS NULL AND ${t.expiresAt} IS NULL)
       OR (${t.collectionId} IS NULL AND ${t.mcpServerId} IS NOT NULL AND ${t.mcpSessionId} IS NOT NULL AND ${t.expiresAt} IS NOT NULL)
       OR (${t.collectionId} IS NULL AND ${t.mcpServerId} IS NOT NULL AND ${t.mcpSessionId} IS NULL AND ${t.expiresAt} IS NULL)`,
    ),
  ],
);

/**
 * Generic byte-storage staging tier. Decoupled from any MCP server scope:
 * a host (e.g. eneo) POSTs bytes to `/api/uploads` and gets a URL handle;
 * the LLM later calls `ingest_urls(url)` which recognizes the self-URL,
 * reads the bytes from S3, persists them into a real MCP-scoped
 * `uploaded_file` row, indexes them, and one-shot-deletes the staging row.
 *
 * Lifecycle: insert on upload → consume by `ingest_urls` (delete row + S3
 * object) OR expire after `STAGED_FILE_TTL_HOURS` (cleanup job purges).
 * The tier never accumulates beyond TTL.
 *
 * No status / no MCP fields — these are bytes-only. Validation (MIME / size)
 * happens at upload time; ingestion semantics belong to the consumer side.
 */
export const stagedFile = pgTable(
  "staged_file",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storageKey: text("storage_key").notNull(),
    contentHash: bytea("content_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** NOT NULL — staging is always transient. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("staged_file_expires_at_idx").on(t.expiresAt)],
);

/**
 * One chunk of an indexed content unit. Source-polymorphic:
 *   - `pageId` set (and `uploadedFileId` null) → chunk derived from a
 *     crawled page (the original case).
 *   - `uploadedFileId` set (and `pageId` null) → chunk derived from an
 *     operator-uploaded file.
 * The CHECK constraint enforces exactly-one-set. `pageRange` ("5" or "5-7")
 * and `section` ("Heading 1 > Heading 2") carry citation locators for the
 * file path; both are NULL for page-derived chunks.
 */
export const chunk = pgTable(
  "chunk",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pageId: uuid("page_id").references(() => page.id, { onDelete: "cascade" }),
    uploadedFileId: uuid("uploaded_file_id").references(() => uploadedFile.id, {
      onDelete: "cascade",
    }),
    chunkNo: integer("chunk_no").notNull(),
    text: text("text").notNull(),
    pageRange: text("page_range"),
    section: text("section"),
  },
  (t) => [
    uniqueIndex("chunk_page_chunk_no_uq").on(t.pageId, t.chunkNo),
    uniqueIndex("chunk_uploaded_file_chunk_no_uq").on(t.uploadedFileId, t.chunkNo),
    check(
      "chunk_source_xor_check",
      sql`(${t.pageId} IS NOT NULL) <> (${t.uploadedFileId} IS NOT NULL)`,
    ),
  ],
);

/**
 * Per-URL event log for a `crawl_run`. One row per (run, url) — captures the
 * outcome of every URL Crawlee touched during that run so the operator can
 * answer "which URL failed and why?" on the Source detail page.
 *
 * Statuses:
 *   - `indexed`        — fetched + content changed (or new); page persisted.
 *   - `unchanged`      — fetched; same content_hash as existing page row.
 *   - `http_error`     — Crawlee got a non-2xx after retries. `http_status` set.
 *   - `timeout`        — request handler timed out.
 *   - `fetch_error`    — other Crawlee-side failure (DNS, malformed, etc).
 *   - `indexing_error` — fetched OK but chunking/embedding/persist failed.
 *
 * `page_id` links to the persisted page row (null for failures). FK uses
 * `SET NULL` so deleting a `page` doesn't blow away historic event rows.
 */
export const crawlRunPage = pgTable(
  "crawl_run_page",
  {
    crawlRunId: uuid("crawl_run_id")
      .references(() => crawlRun.id, { onDelete: "cascade" })
      .notNull(),
    url: text("url").notNull(),
    status: text("status", {
      enum: ["indexed", "unchanged", "http_error", "timeout", "fetch_error", "indexing_error"],
    }).notNull(),
    httpStatus: integer("http_status"),
    errorMessage: text("error_message"),
    pageId: uuid("page_id").references(() => page.id, { onDelete: "set null" }),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.crawlRunId, t.url] })],
);

// ---------------------------------------------------------------------------
// `chunk_embedding_{dim}` tables are NOT defined here. They're created at
// runtime (lazily, on first registration of an embedding_model with that dim)
// by `src/lib/db/chunk-embedding-tables.ts`. Read/write queries against them
// are built with `sql` template literals because the table name is dynamic.
// ---------------------------------------------------------------------------
