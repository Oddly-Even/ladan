import { sql } from "drizzle-orm";
import { db } from "./client";

/**
 * Per-dim chunk-embedding tables are created lazily — the first time an
 * `embedding_model` row with that `dim` is registered. The DDL is one
 * `CREATE TABLE IF NOT EXISTS` + one HNSW index. Subsequent calls with the
 * same dim are no-ops.
 *
 * Read & write queries are built against these tables via `sql` template
 * literals because the table name is dynamic (`chunk_embedding_${dim}`).
 *
 * **Cap on dim values**: an attacker who can register embedding models could
 * spam unbounded DDL. We hard-fail if the dim isn't in [1, MAX_DIM]; in
 * practice the operator sees 1-3 distinct dims (1536 for OpenAI's
 * text-embedding-3-small, 768 for nomic-embed-text, etc.).
 */
const MAX_DIM = 4096;

export function tableNameForDim(dim: number): string {
  if (!Number.isInteger(dim) || dim < 1 || dim > MAX_DIM) {
    throw new Error(`Invalid embedding dimension: ${dim} (must be 1..${MAX_DIM})`);
  }
  return `chunk_embedding_${dim}`;
}

export async function ensureChunkEmbeddingTable(dim: number): Promise<string> {
  const tableName = tableNameForDim(dim);

  // pgvector extension must already exist (created by the initial migration).
  // Identifier interpolation is safe here because `tableName` is derived from a
  // validated integer, not from untrusted input.
  await db.execute(
    sql.raw(`
    CREATE TABLE IF NOT EXISTS "${tableName}" (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      chunk_id uuid NOT NULL REFERENCES chunk(id) ON DELETE CASCADE,
      embedding_model_id uuid NOT NULL REFERENCES embedding_model(id),
      embedding vector(${dim}) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "${tableName}_chunk_model_uq" UNIQUE (chunk_id, embedding_model_id)
    );
  `),
  );

  await db.execute(
    sql.raw(`
    CREATE INDEX IF NOT EXISTS "${tableName}_embedding_hnsw"
      ON "${tableName}" USING hnsw (embedding vector_cosine_ops);
  `),
  );

  return tableName;
}
