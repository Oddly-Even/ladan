/**
 * Reconcile one Tier-2 derived table — the `(collection, type, model, dim)`
 * tuple. Computes the DESIRED set of `(chunk_id, content_hash)` (every ready
 * chunk of this type whose owner is a current member of the collection, under
 * the tuple's model), diffs it against the table's CURRENT contents, and
 * patches: copy missing vectors out of the Tier-1 cache, delete rows whose
 * chunk left the set. The table is dropped when the desired set is empty.
 *
 * A collection may legitimately have live tables for MORE than one model at a
 * time — an in-flight model migration backfills the target ('building') while
 * the active model still serves search, and keeps the old model ('retained')
 * after cutover for rollback. So the tuple's model is validated against the
 * `collection_embedding_model` membership set, NOT against the single pinned
 * `collection.embedding_model_id`. The desired-set query runs under the
 * tuple's own model id + passagePrefix. A table is dropped only when its model
 * is no longer a member (true stale: migration cleanup, or collection gone).
 *
 * Vectors are never re-embedded here — they are looked up in `embedding_cache`
 * by `(modelKey, sha256(passagePrefix ‖ chunk.text))`, the same hash the
 * cache-aware embedder wrote at ingest time. A cache miss (rare; only if a
 * reconcile races ahead of the cache write) is skipped and the tuple is
 * re-enqueued with a delay rather than fabricating a vector.
 */
import { and, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collectionEmbeddingModel, embeddingModel, sourceDocument } from "@/lib/db/schema";
import {
  dropDerivedTable,
  ensureDerivedTable,
  ensureDerivedIndex,
  type DerivedKey,
  type PageType,
} from "@/lib/db/chunk-embedding-tables";
import { enqueueReconcileTuple } from "@/lib/queue/reconcile-queue";
import { logger } from "@/lib/logger";

export type ReconcileTuple = {
  collectionId: string;
  type: PageType;
  modelKey: number;
  dim: number;
};

export async function reconcileTuple(tuple: ReconcileTuple): Promise<void> {
  const log = logger.child({ reconcile: tuple });

  // Resolve the model the tuple NAMES (by stable seq), and confirm it is a
  // current member of this collection. Membership — not the single pinned
  // model — is the source of truth, so a migration's 'building'/'retained'
  // tables survive while the collection still serves a different active model.
  const [model] = await db
    .select({
      embeddingModelId: embeddingModel.id,
      seq: embeddingModel.seq,
      dim: embeddingModel.dim,
      passagePrefix: embeddingModel.passagePrefix,
    })
    .from(collectionEmbeddingModel)
    .innerJoin(embeddingModel, eq(embeddingModel.id, collectionEmbeddingModel.embeddingModelId))
    .where(
      and(
        eq(collectionEmbeddingModel.collectionId, tuple.collectionId),
        eq(embeddingModel.seq, tuple.modelKey),
      ),
    )
    .limit(1);

  const key: DerivedKey = {
    collectionId: tuple.collectionId,
    modelKey: tuple.modelKey,
    dim: tuple.dim,
    type: tuple.type,
  };

  // Model is no longer a member of the collection (migration cleanup dropped
  // its membership, or the collection itself is gone → cascade removed the
  // row), or its registered dim no longer matches the tuple → the tuple is
  // stale; drop whatever table it named.
  if (!model || model.dim !== tuple.dim) {
    await dropDerivedTable(key);
    return;
  }

  // One shared desired-set fragment drives the emptiness check, the delete,
  // the insert, and the miss count — all set-based in Postgres. The old path
  // materialized every (chunk_id, content_hash) into a JS Set (O(table)
  // memory per job) and round-tripped each vector through a multi-VALUES
  // upsert (2 bind params per row → the 65 535-param ceiling around ~32k
  // rows). Server-side, the diff costs no transfer and has no row ceiling.
  const desiredSql = desiredSetSql(tuple, model.embeddingModelId, model.passagePrefix);

  const [desiredCount] = (await db.execute(
    sql`SELECT count(*)::int AS n FROM (${desiredSql}) d`,
  )) as unknown as { n: number }[];
  if (Number(desiredCount?.n ?? 0) === 0) {
    await dropDerivedTable(key);
    return;
  }

  const tableName = await ensureDerivedTable(key);
  const table = sql.raw(`"${tableName}"`);

  // Rows whose chunk left the desired set. NOT EXISTS (not NOT IN): same
  // semantics for non-null chunk_id, but plans as an anti-join.
  await db.execute(sql`
    DELETE FROM ${table} t
    WHERE NOT EXISTS (SELECT 1 FROM (${desiredSql}) d WHERE d.chunk_id = t.chunk_id)
  `);

  // Copy missing vectors straight from Tier 1, sliced to the tuple's dim
  // (`embedding_cache.embedding` is the model's NATIVE length; Matryoshka
  // truncation needs no renormalization for cosine — and a cached vector
  // SHORTER than dim fails the vector(dim) typmod check, matching the old
  // code's throw). ON CONFLICT DO NOTHING despite the NOT EXISTS guard:
  // a concurrent ingest (file-ingest worker writes the same ce_* tables via
  // upsertDerivedRows) can race this insert. DO NOTHING is equivalent to the
  // old DO UPDATE because (text, model) fully determines the vector.
  await db.execute(sql`
    INSERT INTO ${table} (chunk_id, embedding)
    SELECT d.chunk_id, (ec.embedding)[1:${sql.raw(String(key.dim))}]::vector(${sql.raw(String(key.dim))})
    FROM (${desiredSql}) d
    JOIN embedding_cache ec
      ON ec.model_key = ${tuple.modelKey} AND ec.content_hash = d.content_hash
    WHERE NOT EXISTS (SELECT 1 FROM ${table} t WHERE t.chunk_id = d.chunk_id)
    ON CONFLICT (chunk_id) DO NOTHING
  `);

  // Cache misses = desired rows with no Tier-1 row AND no ce_* row. The
  // second clause matters: rows already materialized by an earlier run whose
  // cache entries were since pruned must not re-enqueue forever.
  const [missCount] = (await db.execute(sql`
    SELECT count(*)::int AS n
    FROM (${desiredSql}) d
    WHERE NOT EXISTS (
        SELECT 1 FROM embedding_cache ec
        WHERE ec.model_key = ${tuple.modelKey} AND ec.content_hash = d.content_hash
      )
      AND NOT EXISTS (SELECT 1 FROM ${table} t WHERE t.chunk_id = d.chunk_id)
  `)) as unknown as { n: number }[];
  const missing = Number(missCount?.n ?? 0);
  if (missing > 0) {
    log.warn({ missing }, "reconcile: cache misses; re-enqueueing tuple");
    await enqueueReconcileTuple(tuple, { delayMs: 30_000 });
  }

  // Build the HNSW index AFTER the fill (no-op once it exists). On the first
  // reconcile the table was just created index-less, so the bulk insert above
  // skipped per-row graph maintenance; this builds it once over the full set.
  await ensureDerivedIndex(key);
}

/**
 * The desired-set fragment: every ready `(chunk_id, content_hash)` of this
 * tuple's type whose owner is a current member of the collection, hashed the
 * same way the cache-aware embedder wrote Tier 1 (`embeddingInputHash`).
 * Composed as a subquery into the count / delete / insert / miss statements —
 * one definition so the four can't drift.
 */
function desiredSetSql(
  tuple: ReconcileTuple,
  embeddingModelId: string,
  passagePrefix: string,
): SQL {
  // Uploaded files are type `file` and own their chunks directly. Collection
  // uploads are still reconciled from `uploaded_file`; source-backed manual
  // uploads/crawled files come through `source_document`.
  const fileBound = sql`
    SELECT c.id AS chunk_id, digest(${passagePrefix} || c.text, 'sha256') AS content_hash
    FROM chunk c
    JOIN uploaded_file uf ON uf.id = c.uploaded_file_id
    WHERE c.embedding_model_id = ${embeddingModelId}::uuid
      AND uf.collection_id = ${tuple.collectionId}::uuid
      AND uf.status = 'ready'
  `;

  const sourceDocumentBound = sql`
    SELECT c.id AS chunk_id, digest(${passagePrefix} || c.text, 'sha256') AS content_hash
    FROM chunk c
    JOIN ${sourceDocument} sd ON sd.id = c.source_document_id
    WHERE c.embedding_model_id = ${embeddingModelId}::uuid
      AND sd.collection_id = ${tuple.collectionId}::uuid
      AND sd.status = 'ready'
      AND ${
        tuple.type === "file"
          ? sql`sd.kind IN ('file', 'manual_upload')`
          : tuple.type === "document"
            ? sql`sd.kind = 'push'`
            : tuple.type === "curated"
              ? sql`sd.kind = 'curated'`
              : sql`sd.kind = ${tuple.type}`
      }
  `;

  return tuple.type === "file"
    ? sql`${fileBound} UNION ${sourceDocumentBound}`
    : sourceDocumentBound;
}
