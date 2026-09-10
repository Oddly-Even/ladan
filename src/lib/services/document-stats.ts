/**
 * Document pipeline counts for a service's declared knowledge — the inputs
 * the lifecycle fold needs to distinguish draft/building/updating/ready.
 *
 * `source_document` is the normalized state for crawls, push and curated
 * content; `uploaded_file` exposes the upload pipeline before normalization.
 * Count both state machines so publication can distinguish actual queued or
 * indexed knowledge from an empty source configuration.
 *
 * A processed upload normally becomes a `source_document`, so it is counted
 * there. Tabular files (spreadsheets, CSV) are the exception: the tabular
 * pipeline keeps them as an `uploaded_file` with `tabular_metadata` and never
 * writes a document or chunks — they are queried directly, not retrieved. They
 * are usable knowledge all the same, so a ready tabular upload counts as ready.
 */
import { and, count, eq, inArray, isNotNull } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { sourceDocument, uploadedFile } from "@/lib/db/schema";

export type ServiceDocumentStats = { ready: number; pending: number; failed: number };

const ZERO: ServiceDocumentStats = { ready: 0, pending: 0, failed: 0 };

/**
 * The same five counts as `loadServiceDocumentStats`, but grouped by collection
 * so a whole page of services resolves in one round of queries instead of one
 * round per service. A document belongs to exactly one collection, so summing
 * a service's declared collections reproduces the single-service numbers
 * exactly — this is a batching change, not an approximation.
 */
export async function loadDocumentStatsByCollection(
  collectionIds: string[],
): Promise<Map<string, ServiceDocumentStats>> {
  const stats = new Map<string, ServiceDocumentStats>();
  if (collectionIds.length === 0) return stats;

  const bump = (id: string, key: keyof ServiceDocumentStats, total: number) => {
    const entry = stats.get(id) ?? { ...ZERO };
    entry[key] += total;
    stats.set(id, entry);
  };

  const [ready, readyTabular, pendingFiles, pendingDocs, failedFiles, failedDocs] =
    await Promise.all([
      db
        .select({ collectionId: sourceDocument.collectionId, total: count() })
        .from(sourceDocument)
        .where(
          and(
            inArray(sourceDocument.collectionId, collectionIds),
            eq(sourceDocument.status, "ready"),
          ),
        )
        .groupBy(sourceDocument.collectionId),
      db
        .select({ collectionId: uploadedFile.collectionId, total: count() })
        .from(uploadedFile)
        .where(
          and(
            inArray(uploadedFile.collectionId, collectionIds),
            eq(uploadedFile.status, "ready"),
            isNotNull(uploadedFile.tabularMetadata),
          ),
        )
        .groupBy(uploadedFile.collectionId),
      db
        .select({ collectionId: uploadedFile.collectionId, total: count() })
        .from(uploadedFile)
        .where(
          and(
            inArray(uploadedFile.collectionId, collectionIds),
            inArray(uploadedFile.status, ["queued", "processing"]),
          ),
        )
        .groupBy(uploadedFile.collectionId),
      db
        .select({ collectionId: sourceDocument.collectionId, total: count() })
        .from(sourceDocument)
        .where(
          and(
            inArray(sourceDocument.collectionId, collectionIds),
            inArray(sourceDocument.status, ["pending", "indexing"]),
          ),
        )
        .groupBy(sourceDocument.collectionId),
      db
        .select({ collectionId: uploadedFile.collectionId, total: count() })
        .from(uploadedFile)
        .where(
          and(inArray(uploadedFile.collectionId, collectionIds), eq(uploadedFile.status, "failed")),
        )
        .groupBy(uploadedFile.collectionId),
      db
        .select({ collectionId: sourceDocument.collectionId, total: count() })
        .from(sourceDocument)
        .where(
          and(
            inArray(sourceDocument.collectionId, collectionIds),
            eq(sourceDocument.status, "failed"),
          ),
        )
        .groupBy(sourceDocument.collectionId),
    ]);

  for (const row of ready) bump(row.collectionId, "ready", row.total);
  for (const row of readyTabular) {
    if (row.collectionId !== null) bump(row.collectionId, "ready", row.total);
  }
  for (const row of pendingDocs) bump(row.collectionId, "pending", row.total);
  for (const row of failedDocs) bump(row.collectionId, "failed", row.total);
  // `uploaded_file.collection_id` is nullable (a staged upload not yet routed to
  // a space). Such a row belongs to no service's knowledge, so it is dropped
  // here exactly as the single-service `inArray` filter dropped it before.
  for (const row of pendingFiles) {
    if (row.collectionId !== null) bump(row.collectionId, "pending", row.total);
  }
  for (const row of failedFiles) {
    if (row.collectionId !== null) bump(row.collectionId, "failed", row.total);
  }
  return stats;
}

/** Sum the per-collection stats a service declares. */
export function sumDocumentStats(
  byCollection: Map<string, ServiceDocumentStats>,
  collectionIds: string[],
): ServiceDocumentStats {
  const total = { ...ZERO };
  for (const id of collectionIds) {
    const entry = byCollection.get(id);
    if (!entry) continue;
    total.ready += entry.ready;
    total.pending += entry.pending;
    total.failed += entry.failed;
  }
  return total;
}

export async function loadServiceDocumentStats(
  collectionIds: string[],
): Promise<ServiceDocumentStats> {
  if (collectionIds.length === 0) return { ready: 0, pending: 0, failed: 0 };
  const [
    [readyRow],
    [readyTabularRow],
    [pendingFileRow],
    [pendingSourceRow],
    [failedFileRow],
    [failedSourceRow],
  ] = await Promise.all([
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
          eq(uploadedFile.status, "ready"),
          isNotNull(uploadedFile.tabularMetadata),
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
    ready: (readyRow?.total ?? 0) + (readyTabularRow?.total ?? 0),
    pending: (pendingFileRow?.total ?? 0) + (pendingSourceRow?.total ?? 0),
    failed: (failedFileRow?.total ?? 0) + (failedSourceRow?.total ?? 0),
  };
}
