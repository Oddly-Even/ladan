/**
 * Test helper: synchronously materialize a collection's Tier-2 derived search
 * tables from Tier-1 + current membership. In production the reconcile worker
 * does this off a BullMQ job; tests call this directly after an ingest/crawl
 * step (which populated the Tier-1 cache) and before searching.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, embeddingModel } from "@/lib/db/schema";
import { PAGE_TYPES } from "@/lib/db/chunk-embedding-tables";
import { reconcileTuple } from "@/lib/reconcile/reconcile-tuple";

export async function reconcileCollection(collectionId: string): Promise<void> {
  const [m] = await db
    .select({ seq: embeddingModel.seq, dim: embeddingModel.dim })
    .from(collection)
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .where(eq(collection.id, collectionId))
    .limit(1);
  if (!m) throw new Error(`collection ${collectionId} not found`);
  for (const type of PAGE_TYPES) {
    await reconcileTuple({ collectionId, type, modelKey: m.seq, dim: m.dim });
  }
}
