/**
 * Fan-out helper: translate "collection X changed" into the per-tuple
 * reconcile jobs that keep its Tier-2 derived tables in sync. Each collection
 * pins one embedding model, so a change enqueues one job per page type
 * `(collection, type, modelKey, dim)`. Types with no chunks reconcile to an
 * empty set and drop their table — so enqueuing all types is both correct
 * (catches deletions that emptied a type) and cheap (coalesced + fast no-ops).
 */
import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, embeddingModel } from "@/lib/db/schema";
import { PAGE_TYPES } from "@/lib/db/chunk-embedding-tables";
import { enqueueReconcileTuple } from "@/lib/queue/reconcile-queue";
import { enqueueTopicMine } from "@/lib/queue/eval-queue";

export async function enqueueReconcileForCollections(collectionIds: string[]): Promise<void> {
  const ids = [...new Set(collectionIds)];
  if (ids.length === 0) return;

  const rows = await db
    .select({
      collectionId: collection.id,
      modelKey: embeddingModel.seq,
      dim: embeddingModel.dim,
    })
    .from(collection)
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .where(inArray(collection.id, ids));

  for (const row of rows) {
    for (const type of PAGE_TYPES) {
      await enqueueReconcileTuple({
        collectionId: row.collectionId,
        type,
        modelKey: row.modelKey,
        dim: row.dim,
      });
    }
    // Content changed ⇒ the space's topic aggregate is stale too. Debounced;
    // the topic job's own signature gate keeps premature runs cheap.
    await enqueueTopicMine(row.collectionId);
  }
}

/**
 * Like `enqueueReconcileForCollections` but targets one EXPLICIT model rather
 * than the collection's current active pin. Used by the embedding-model
 * migration engine to build the target model's Tier-2 tables while the
 * collection still serves its active model. The model must already be a
 * `collection_embedding_model` member of the collection (the engine inserts a
 * 'building' row first), or reconcile will treat these tuples as stale and
 * drop the tables it just built.
 */
export async function enqueueReconcileForModel(
  collectionId: string,
  modelKey: number,
  dim: number,
): Promise<void> {
  for (const type of PAGE_TYPES) {
    await enqueueReconcileTuple({ collectionId, type, modelKey, dim });
  }
}
