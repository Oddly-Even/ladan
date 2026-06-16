import { createHash } from "node:crypto";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db } from "./client";
import { embeddingCache } from "./schema";

/**
 * Two-tier embedding storage helpers.
 *
 * **Tier 1 — `embedding_cache`** (a static Drizzle table): a global,
 * content-addressed, compute-once store keyed by `(model_key, content_hash)`.
 * Holds the model's NATIVE full-length vector in a portable `real[]` column —
 * no `vector(dim)` type, no dim in the key, no index beyond the PK. Its job is
 * to never send an identical string to the embedding API twice.
 *
 * **Tier 2 — `ce_*` derived tables** (created at runtime here): one per
 * `(collection, model, dim, page-type)` tuple, each `(chunk_id, vector(dim))`
 * + an HNSW index. A kNN hits exactly one of these per (collection, type), so
 * collection / model / type scope is encoded in *which table you query* — no
 * post-filtering. Populated by copying (and truncating to `dim`) from Tier 1.
 *
 * Read & write queries against Tier-2 tables are built with `sql` template
 * literals because the table name is dynamic; every interpolated name is
 * derived from validated components (UUID, positive int, bounded dim, known
 * type), never from untrusted free text.
 */

/**
 * pgvector caps an HNSW index on `vector` at 2000 dims and on `halfvec` at 4000.
 * Models above 2000 dims (e.g. 3072-dim OpenAI/Gemini "large" embeddings) are
 * therefore indexed through a `halfvec` cast — see `ensureDerivedTable` and
 * `cosineKnnDistance`. MAX_DIM tracks the halfvec ceiling so any dim we accept
 * is actually indexable (a higher dim would create the table but fail the index
 * build, leaving an unsearchable table).
 */
const HNSW_VECTOR_MAX_DIM = 2000;
const MAX_DIM = 4000;

/** Rows per INSERT when filling a derived table — bounds the SQL text size and
 *  Postgres parse cost on a large (tens-of-thousands-of-rows) fill. */
const DERIVED_INSERT_BATCH = 500;

function assertDim(dim: number): void {
  if (!Number.isInteger(dim) || dim < 1 || dim > MAX_DIM) {
    throw new Error(`Invalid embedding dimension: ${dim} (must be 1..${MAX_DIM})`);
  }
}

function indexUsesHalfvec(dim: number): boolean {
  return dim > HNSW_VECTOR_MAX_DIM;
}

/**
 * Cosine-distance expression `embedding <=> query` for a derived-table kNN.
 * Above `HNSW_VECTOR_MAX_DIM` both operands are cast to `halfvec(dim)` so the
 * query matches the halfvec HNSW index (a plain `vector` index can't exist at
 * that dim); at or below it, plain `vector`. `column` is a trusted SQL fragment
 * (the aliased `embedding` column); `literal` is the bracketed query-vector
 * string, bound as a parameter. `<=>` is identical cosine distance for both
 * operator classes, so callers compute similarity as `1 - distance` either way.
 */
export function cosineKnnDistance(column: SQL, literal: string, dim: number): SQL {
  assertDim(dim);
  if (indexUsesHalfvec(dim)) {
    const half = sql.raw(`halfvec(${dim})`);
    return sql`${column}::${half} <=> ${literal}::${half}`;
  }
  return sql`${column} <=> ${literal}::vector`;
}

// ---------------------------------------------------------------------------
// Tier 1 — content-addressed cache
// ---------------------------------------------------------------------------

/**
 * Hash the EXACT string sent to the embedding API: `passagePrefix ‖ text`.
 * Two `update()` calls (not string concat) so the prefix/text boundary is
 * unambiguous. Because `passagePrefix` is operator-editable, hashing the real
 * input means a prefix edit changes every hash → cache miss → re-embed, with
 * no explicit invalidation step. Raw 32-byte digest, same scheme as
 * `source_document.content_hash`, so it round-trips through the `bytea` column.
 */
export function embeddingInputHash(passagePrefix: string, text: string): Buffer {
  return createHash("sha256").update(passagePrefix).update(text).digest();
}

/**
 * Fetch cached native vectors for `(modelKey, hash)` pairs. Returns a map from
 * hex-encoded content hash → vector; absent hashes are cache misses.
 */
export async function lookupCachedEmbeddings(
  modelKey: number,
  hashes: Buffer[],
): Promise<Map<string, number[]>> {
  const result = new Map<string, number[]>();
  if (hashes.length === 0) return result;
  const unique = new Map<string, Buffer>();
  for (const h of hashes) unique.set(h.toString("hex"), h);
  const rows = await db
    .select({ contentHash: embeddingCache.contentHash, embedding: embeddingCache.embedding })
    .from(embeddingCache)
    .where(
      and(
        eq(embeddingCache.modelKey, modelKey),
        inArray(embeddingCache.contentHash, [...unique.values()]),
      ),
    );
  for (const r of rows) result.set(r.contentHash.toString("hex"), r.embedding);
  return result;
}

/** Insert cache rows, ignoring any that already exist (PK conflict). */
export async function putCachedEmbeddings(
  modelKey: number,
  rows: { contentHash: Buffer; embedding: number[]; dim: number }[],
): Promise<void> {
  if (rows.length === 0) return;
  await db
    .insert(embeddingCache)
    .values(
      rows.map((r) => ({
        modelKey,
        contentHash: r.contentHash,
        embedding: r.embedding,
        dim: r.dim,
      })),
    )
    .onConflictDoNothing();
}

// ---------------------------------------------------------------------------
// Tier 2 — derived per-(collection, model, dim, type) search tables
// ---------------------------------------------------------------------------

export type PageType = "e_service" | "web_page" | "file" | "document" | "feed_entry" | "curated";
export const PAGE_TYPES: readonly PageType[] = [
  "e_service",
  "web_page",
  "file",
  "document",
  "feed_entry",
  "curated",
] as const;

export type DerivedKey = {
  collectionId: string;
  modelKey: number;
  dim: number;
  type: PageType;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPE_CODE: Record<PageType, string> = {
  e_service: "e",
  web_page: "w",
  file: "f",
  document: "d",
  feed_entry: "fe",
  curated: "c",
};

function collKey(collectionId: string): string {
  return collectionId.replace(/-/g, "").slice(0, 12);
}

/**
 * `ce_<coll12hex>_<modelKey>_<dim>_<typeCode>`. Well under the 63-char
 * identifier limit; collision-safe at single-tenant scale. Validates every
 * component so the name is safe to interpolate with `sql.raw`.
 */
export function derivedTableName(key: DerivedKey): string {
  if (!UUID_RE.test(key.collectionId)) {
    throw new Error(`malformed collectionId: ${key.collectionId}`);
  }
  if (!Number.isInteger(key.modelKey) || key.modelKey < 1) {
    throw new Error(`invalid modelKey: ${key.modelKey}`);
  }
  assertDim(key.dim);
  const code = TYPE_CODE[key.type];
  if (!code) throw new Error(`invalid page type: ${key.type}`);
  return `ce_${collKey(key.collectionId)}_${key.modelKey}_${key.dim}_${code}`;
}

export async function ensureDerivedTable(key: DerivedKey): Promise<string> {
  const name = derivedTableName(key);
  await db.execute(
    sql.raw(`
    CREATE TABLE IF NOT EXISTS "${name}" (
      chunk_id uuid PRIMARY KEY REFERENCES chunk(id) ON DELETE CASCADE,
      embedding vector(${key.dim}) NOT NULL
    );
  `),
  );
  return name;
}

/**
 * Build the table's HNSW index if missing. Kept SEPARATE from `ensureDerivedTable`
 * and run AFTER the bulk fill: inserting many rows into an already-indexed table
 * makes pgvector maintain the HNSW graph row-by-row (very CPU-heavy), whereas
 * bulk-loading first then indexing once is far cheaper. Idempotent
 * (`IF NOT EXISTS`), so incremental reconciles — where the index already exists
 * and the few new rows just maintain it — skip straight past this.
 *
 * The build is pinned to a single backend (`max_parallel_maintenance_workers = 0`)
 * so it can't saturate every core and wedge a small box, with enough
 * `maintenance_work_mem` to build in memory instead of spilling to disk. Both are
 * `SET LOCAL`, so they apply only to this build's transaction.
 *
 * Above 2000 dims pgvector's `vector` HNSW is unavailable; index a `halfvec`
 * cast instead (supported to 4000). The kNN query casts to match — see
 * `cosineKnnDistance`.
 */
export async function ensureDerivedIndex(key: DerivedKey): Promise<void> {
  const name = derivedTableName(key);
  const indexOps = indexUsesHalfvec(key.dim)
    ? `(embedding::halfvec(${key.dim})) halfvec_cosine_ops`
    : `embedding vector_cosine_ops`;
  await db.transaction(async (tx) => {
    await tx.execute(sql.raw("SET LOCAL max_parallel_maintenance_workers = 0"));
    await tx.execute(sql.raw("SET LOCAL maintenance_work_mem = '256MB'"));
    await tx.execute(
      sql.raw(`CREATE INDEX IF NOT EXISTS "${name}_hnsw" ON "${name}" USING hnsw (${indexOps});`),
    );
  });
}

/**
 * Insert/update derived rows. Vectors come from Tier 1 at native length and
 * are truncated to `dim` (Matryoshka); for `vector_cosine_ops` truncation
 * needs no renormalization. A vector shorter than `dim` is a misconfiguration
 * and throws rather than padding.
 */
export async function upsertDerivedRows(
  key: DerivedKey,
  rows: { chunkId: string; embedding: number[] }[],
): Promise<void> {
  if (rows.length === 0) return;
  const name = derivedTableName(key);
  // Insert in batches rather than one statement: each vector is a multi-KB text
  // literal, so a full multi-collection fill (tens of thousands of rows) would
  // otherwise build a hundreds-of-MB SQL string in the worker and hand Postgres
  // one giant parse. One statement per batch bounds both, and the `await`
  // between batches yields the worker's event loop so the fill stays responsive
  // and the BullMQ lock keeps renewing.
  for (let i = 0; i < rows.length; i += DERIVED_INSERT_BATCH) {
    const values = rows.slice(i, i + DERIVED_INSERT_BATCH).map((r) => {
      if (!UUID_RE.test(r.chunkId)) throw new Error(`malformed chunkId: ${r.chunkId}`);
      if (r.embedding.length < key.dim) {
        throw new Error(
          `embedding length ${r.embedding.length} < dim ${key.dim} for chunk ${r.chunkId}`,
        );
      }
      const literal = "[" + r.embedding.slice(0, key.dim).join(",") + "]";
      return sql`(${r.chunkId}::uuid, ${literal}::vector)`;
    });
    await db.execute(sql`
      INSERT INTO ${sql.raw(`"${name}"`)} (chunk_id, embedding)
      VALUES ${sql.join(values, sql`, `)}
      ON CONFLICT (chunk_id) DO UPDATE SET embedding = excluded.embedding
    `);
  }
}

export async function dropDerivedTable(key: DerivedKey): Promise<void> {
  const name = derivedTableName(key);
  await db.execute(sql.raw(`DROP TABLE IF EXISTS "${name}"`));
}

export async function tableExists(name: string): Promise<boolean> {
  const rows = await db.execute(
    sql`SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = ${name} LIMIT 1`,
  );
  return (rows as unknown as unknown[]).length > 0;
}

/**
 * Which of the given table names physically exist — one round trip for the
 * whole candidate list. The search path probes (collections × page types)
 * derived tables per request; checking them one `tableExists` at a time made
 * that an N+1 against information_schema.
 */
export async function filterExistingTables(names: string[]): Promise<Set<string>> {
  if (names.length === 0) return new Set();
  // One bound parameter per name (a bare array param would be spread into a
  // ROW tuple by the sql template, which ANY() rejects).
  const list = sql.join(
    names.map((n) => sql`${n}`),
    sql`, `,
  );
  const rows = await db.execute(
    sql`SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name IN (${list})`,
  );
  return new Set((rows as unknown as { table_name: string }[]).map((r) => r.table_name));
}

/** List derived table names (optionally by prefix) — used for drop-on-delete. */
export async function listDerivedTableNames(prefix = "ce_"): Promise<string[]> {
  const rows = await db.execute(
    sql`SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name LIKE ${prefix + "%"}`,
  );
  return (rows as unknown as { table_name: string }[]).map((r) => r.table_name);
}

/** Drop every derived table belonging to a collection (used on collection delete). */
export async function dropDerivedTablesForCollection(collectionId: string): Promise<void> {
  if (!UUID_RE.test(collectionId)) throw new Error(`malformed collectionId: ${collectionId}`);
  const names = await listDerivedTableNames(`ce_${collKey(collectionId)}_`);
  if (names.length === 0) return;
  // One statement — DROP TABLE takes a name list, so a collection with many
  // (model × type) tables doesn't pay a round trip per table.
  await db.execute(sql.raw(`DROP TABLE IF EXISTS ${names.map((n) => `"${n}"`).join(", ")}`));
}
