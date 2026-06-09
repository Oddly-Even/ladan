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
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collectionEmbeddingModel, embeddingModel, sourceDocument } from "@/lib/db/schema";
import {
  deleteDerivedRowsByChunk,
  dropDerivedTable,
  ensureDerivedTable,
  ensureDerivedIndex,
  lookupCachedEmbeddings,
  upsertDerivedRows,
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

type DesiredRow = { chunk_id: string; content_hash: Buffer };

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

  const desired = await loadDesired(tuple, model.embeddingModelId, model.passagePrefix);

  if (desired.length === 0) {
    await dropDerivedTable(key);
    return;
  }

  const tableName = await ensureDerivedTable(key);
  const currentRows = await db.execute(sql`SELECT chunk_id FROM ${sql.raw(`"${tableName}"`)}`);
  const current = new Set(
    (currentRows as unknown as { chunk_id: string }[]).map((r) => r.chunk_id),
  );

  const desiredById = new Map<string, Buffer>();
  for (const r of desired) desiredById.set(r.chunk_id, r.content_hash);

  const toDelete = [...current].filter((id) => !desiredById.has(id));
  const toInsertIds = [...desiredById.keys()].filter((id) => !current.has(id));

  if (toDelete.length > 0) {
    await deleteDerivedRowsByChunk(key, toDelete);
  }

  if (toInsertIds.length > 0) {
    const hashes = toInsertIds.map((id) => desiredById.get(id)!);
    const byHash = await lookupCachedEmbeddings(tuple.modelKey, hashes);

    const rows: { chunkId: string; embedding: number[] }[] = [];
    let missing = 0;
    for (const id of toInsertIds) {
      const vec = byHash.get(desiredById.get(id)!.toString("hex"));
      if (vec) rows.push({ chunkId: id, embedding: vec });
      else missing++;
    }

    if (rows.length > 0) await upsertDerivedRows(key, rows);

    if (missing > 0) {
      log.warn({ missing }, "reconcile: cache misses; re-enqueueing tuple");
      await enqueueReconcileTuple(tuple, { delayMs: 30_000 });
    }
  }

  // Build the HNSW index AFTER the fill (no-op once it exists). On the first
  // reconcile the table was just created index-less, so the bulk insert above
  // skipped per-row graph maintenance; this builds it once over the full set.
  await ensureDerivedIndex(key);
}

async function loadDesired(
  tuple: ReconcileTuple,
  embeddingModelId: string,
  passagePrefix: string,
): Promise<DesiredRow[]> {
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
            : sql`sd.kind = ${tuple.type}`
      }
  `;

  const query =
    tuple.type === "file"
      ? sql`${fileBound} UNION ${sourceDocumentBound}`
      : tuple.type === "document"
        ? sourceDocumentBound
        : sourceDocumentBound;

  const rows = await db.execute(query);
  return rows as unknown as DesiredRow[];
}
