import {
  customType,
  integer,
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
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("embedding_model_provider_model_uq").on(t.providerCredentialId, t.modelName),
  ],
);

// ---------------------------------------------------------------------------
// Collections & sources
// ---------------------------------------------------------------------------

export const collection = pgTable("collection", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  embeddingModelId: uuid("embedding_model_id")
    .references(() => embeddingModel.id)
    .notNull(),
  mcpTokenHash: text("mcp_token_hash").notNull(),
  mcpTokenPreview: text("mcp_token_preview").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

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

export const chunk = pgTable(
  "chunk",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pageId: uuid("page_id")
      .references(() => page.id, { onDelete: "cascade" })
      .notNull(),
    chunkNo: integer("chunk_no").notNull(),
    text: text("text").notNull(),
  },
  (t) => [uniqueIndex("chunk_page_chunk_no_uq").on(t.pageId, t.chunkNo)],
);

// ---------------------------------------------------------------------------
// `chunk_embedding_{dim}` tables are NOT defined here. They're created at
// runtime (lazily, on first registration of an embedding_model with that dim)
// by `src/lib/db/chunk-embedding-tables.ts`. Read/write queries against them
// are built with `sql` template literals because the table name is dynamic.
// ---------------------------------------------------------------------------
