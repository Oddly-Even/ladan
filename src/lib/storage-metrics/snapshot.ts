/**
 * Write one authoritative `storage_metric_snapshot` row. Invoked by the
 * periodic `storage-sweep` job (see `src/lib/queue/refresh-sweep.ts`) — NOT a
 * request path, because the S3 `measure()` walk is O(objects) and can take
 * seconds-to-minutes on a large bucket. Prunes rows older than 30 days, like
 * `recordQueueSnapshots`.
 */
import { lte, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { storageMetricSnapshot } from "@/lib/db/schema";
import { databaseBytes, tableSizes } from "./db-size";
import { measureS3 } from "./s3-size";
import { trackedStats } from "./tracked-bytes";

const RETENTION = sql`NOW() - INTERVAL '30 days'`;

export async function recordStorageSnapshot(): Promise<void> {
  const [dbBytes, tables, tracked, s3] = await Promise.all([
    databaseBytes(),
    tableSizes(),
    trackedStats(),
    measureS3(),
  ]);

  await db.insert(storageMetricSnapshot).values({
    dbBytes,
    s3Bytes: s3.s3Bytes,
    s3ObjectCount: s3.s3ObjectCount,
    trackedBytes: tracked.trackedBytes,
    fileCount: tracked.fileCount,
    chunkCount: tracked.chunkCount,
    embeddingCacheRows: tracked.embeddingCacheRows,
    collectionCount: tracked.collectionCount,
    tableSizes: tables,
  });

  await db.delete(storageMetricSnapshot).where(lte(storageMetricSnapshot.ts, RETENTION));
}
