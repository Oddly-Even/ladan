/**
 * Document pipeline counts for a service's declared knowledge — the inputs
 * the lifecycle fold needs to distinguish draft/building/updating/ready.
 *
 * `source_document` is the normalized state for crawls, push and curated
 * content; `uploaded_file` exposes the upload pipeline before normalization.
 * Count both state machines so publication can distinguish actual queued or
 * indexed knowledge from an empty source configuration.
 */
import { and, count, eq, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { sourceDocument, uploadedFile } from "@/lib/db/schema";

export type ServiceDocumentStats = { ready: number; pending: number; failed: number };

export async function loadServiceDocumentStats(
  collectionIds: string[],
): Promise<ServiceDocumentStats> {
  if (collectionIds.length === 0) return { ready: 0, pending: 0, failed: 0 };
  const [[readyRow], [pendingFileRow], [pendingSourceRow], [failedFileRow], [failedSourceRow]] =
    await Promise.all([
      db
        .select({ total: count() })
        .from(sourceDocument)
        .where(
          and(
            inArray(sourceDocument.collectionId, collectionIds),
            eq(sourceDocument.status, "ready"),
          ),
        ),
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
        .from(sourceDocument)
        .where(
          and(
            inArray(sourceDocument.collectionId, collectionIds),
            inArray(sourceDocument.status, ["pending", "indexing"]),
          ),
        ),
      db
        .select({ total: count() })
        .from(uploadedFile)
        .where(
          and(inArray(uploadedFile.collectionId, collectionIds), eq(uploadedFile.status, "failed")),
        ),
      db
        .select({ total: count() })
        .from(sourceDocument)
        .where(
          and(
            inArray(sourceDocument.collectionId, collectionIds),
            eq(sourceDocument.status, "failed"),
          ),
        ),
    ]);
  return {
    ready: readyRow?.total ?? 0,
    pending: (pendingFileRow?.total ?? 0) + (pendingSourceRow?.total ?? 0),
    failed: (failedFileRow?.total ?? 0) + (failedSourceRow?.total ?? 0),
  };
}
