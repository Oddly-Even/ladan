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
  }
}
