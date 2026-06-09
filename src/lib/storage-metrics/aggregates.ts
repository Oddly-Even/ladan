/**
 * Read-side composition for the platform-storage meter (Layer 2 of the cost
 * model — see `src/lib/db/schema.ts` `storageMetricSnapshot`). Combines the
 * cheap live figures (Postgres size + tracked bytes + counts) with the latest
 * authoritative S3 numbers persisted by the `storage-sweep` worker job.
 *
 * Single-tenant per deployment, so every figure here is an instance-global
 * total: the whole instance's footprint *is* one customer's usage. The
 * `/usage` admin page and the `GET /api/admin/storage` endpoint both render
 * this one `StorageStats` shape; a central control plane scrapes the endpoint
 * (one row per customer instance) to roll hosting cost up across deployments.
 */
import { desc } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { storageMetricSnapshot } from "@/lib/db/schema";
import { databaseBytes, tableSizes, type TableSize } from "./db-size";
import { databaseHealth, type DatabaseHealth } from "./db-health";
import { loadStorageGrowth, type StorageGrowth } from "./growth";
import { categorizeTables, type CategorySize } from "./categories";
import { perCollectionStorage, trackedStats, type CollectionStorage } from "./tracked-bytes";

export type StorageStats = {
  /** Live: pg_database_size(current_database()). */
  dbBytes: number;
  /** Live: raw per-table size breakdown (heap + TOAST + indexes), largest-first.
   *  Detail for the machine endpoint; the UI renders `categorySizes` instead. */
  tableSizes: TableSize[];
  /** Live: `tableSizes` collapsed into plain-language categories for operators. */
  categorySizes: CategorySize[];
  /** Live: SUM(size_bytes) across the file tiers. */
  trackedBytes: number;
  fileCount: number;
  chunkCount: number;
  embeddingCacheRows: number;
  collectionCount: number;
  sourceDocumentCount: number;
  /** Live: per-collection tracked file bytes + counts. */
  perCollection: CollectionStorage[];
  /**
   * Authoritative S3 footprint from the last `storage-sweep`. Null until the
   * first sweep has run (the walk is too slow to do live on a request).
   */
  s3Bytes: number | null;
  s3ObjectCount: number | null;
  /** When the S3 numbers were last measured; null before the first sweep. */
  measuredAt: string | null;
  /** Postgres runtime health: cache-hit, connections, dead tuples, top indexes. */
  health: DatabaseHealth;
  /** Local-disk growth rate + capacity projection (days-to-full). */
  growth: StorageGrowth;
};

export async function loadStorageStats(): Promise<StorageStats> {
  const [dbBytes, tables, tracked, perCollection, health, snapshot] = await Promise.all([
    databaseBytes(),
    tableSizes(),
    trackedStats(),
    perCollectionStorage(),
    databaseHealth(),
    db
      .select({
        s3Bytes: storageMetricSnapshot.s3Bytes,
        s3ObjectCount: storageMetricSnapshot.s3ObjectCount,
        ts: storageMetricSnapshot.ts,
      })
      .from(storageMetricSnapshot)
      .orderBy(desc(storageMetricSnapshot.ts))
      .limit(1)
      .then((rows) => rows[0] ?? null),
  ]);

  return {
    dbBytes,
    tableSizes: tables,
    categorySizes: categorizeTables(tables),
    trackedBytes: tracked.trackedBytes,
    fileCount: tracked.fileCount,
    chunkCount: tracked.chunkCount,
    embeddingCacheRows: tracked.embeddingCacheRows,
    collectionCount: tracked.collectionCount,
    sourceDocumentCount: tracked.sourceDocumentCount,
    perCollection,
    s3Bytes: snapshot?.s3Bytes ?? null,
    s3ObjectCount: snapshot?.s3ObjectCount ?? null,
    measuredAt: snapshot?.ts ? snapshot.ts.toISOString() : null,
    health,
    growth: await loadStorageGrowth(dbBytes + tracked.trackedBytes),
  };
}
