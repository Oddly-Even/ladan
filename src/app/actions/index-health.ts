"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth/session";
import { listCollections } from "@/lib/providers/collections";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import { withAudit } from "@/lib/audit/audited";

/**
 * Enqueue a reconcile for one collection — the same job the crawl/ingest/
 * membership paths enqueue. The reconcile worker rebuilds the collection's
 * Tier-2 derived search tables from the Tier-1 cache + current membership.
 */
export async function syncCollectionIndexAction(collectionId: string) {
  await requireSession();
  return withAudit(
    {
      action: "admin.index.reconcile",
      targetType: "collection",
      targetId: collectionId,
      params: { collectionId },
    },
    async () => {
      await enqueueReconcileForCollections([collectionId]);
      revalidatePath("/health");
      return { enqueued: 1 };
    },
  );
}

/** Enqueue a reconcile for every collection. */
export async function syncAllIndexesAction() {
  await requireSession();
  return withAudit(
    { action: "admin.index.reconcile", targetType: "collection", params: { scope: "all" } },
    async () => {
      const cols = await listCollections();
      await enqueueReconcileForCollections(cols.map((c) => c.id));
      revalidatePath("/health");
      return { enqueued: cols.length };
    },
  );
}
