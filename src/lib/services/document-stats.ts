/**
 * Document pipeline counts for a service's declared knowledge — the inputs
 * the lifecycle fold needs to distinguish draft/building/updating/ready.
 *
 * "Ready" counts `source_document` rows (a row exists ⇔ ingest succeeded, for
 * every kind: uploads, push, crawls, curated). Pending/failed count
 * `uploaded_file` rows, the only pipeline whose pre-ingest states are visible
 * per document; crawl-side trouble is covered separately by source health.
 */
import { and, count, eq, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { sourceDocument, uploadedFile } from "@/lib/db/schema";

export type ServiceDocumentStats = { ready: number; pending: number; failed: number };

export async function loadServiceDocumentStats(
  collectionIds: string[],
): Promise<ServiceDocumentStats> {
  if (collectionIds.length === 0) return { ready: 0, pending: 0, failed: 0 };
  const [[readyRow], [pendingRow], [failedRow]] = await Promise.all([
    db
      .select({ total: count() })
      .from(sourceDocument)
      .where(inArray(sourceDocument.collectionId, collectionIds)),
    db
      .select({ total: count() })
      .from(uploadedFile)
      .where(
        and(
          inArray(uploadedFile.collectionId, collectionIds),
          inArray(uploadedFile.status, ["queued", "processing"]),
        ),
      ),
    db
      .select({ total: count() })
      .from(uploadedFile)
      .where(
        and(inArray(uploadedFile.collectionId, collectionIds), eq(uploadedFile.status, "failed")),
      ),
  ]);
  return {
    ready: readyRow?.total ?? 0,
    pending: pendingRow?.total ?? 0,
    failed: failedRow?.total ?? 0,
  };
}
