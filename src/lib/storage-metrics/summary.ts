/**
 * Lean read-side composition for the overview/dashboard Storage panel.
 *
 * `loadStorageStats()` (`./aggregates`) is the full footprint the `/usage` page
 * and the `GET /api/admin/storage` endpoint render. The overview only needs the
 * two tiers an operator reasons about — the Postgres database and the uploaded
 * files — split apart so it's obvious what is what, plus the 30-day growth
 * series for the sparkline.
 *
 * "File storage" here is the *live* tracked footprint (`SUM(size_bytes)` across
 * the file tiers), not the authoritative `storage-sweep` S3 walk: it's instant,
 * always present (no "awaiting first sweep" gap), updates the moment a file is
 * uploaded, and makes Database + File storage reconcile exactly to the total.
 */
import { asc } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { storageMetricSnapshot } from "@/lib/db/schema";
import { databaseBytes } from "./db-size";
import { heapCacheHitRatio } from "./db-health";
import { loadStorageGrowth, type StorageGrowth } from "./growth";
import { trackedStats } from "./tracked-bytes";

export type StorageSummary = {
  /** dbBytes + fileBytes — the two tiers below always sum to this. */
  totalBytes: number;
  /** Live Postgres database size. */
  dbBytes: number;
  /** Live tracked footprint of uploaded files (object storage). */
  fileBytes: number;
  fileCount: number;
  /** Total footprint (db + tracked files) per snapshot, oldest→newest. */
  trend: number[];
  /** Disk-headroom projection (capacity %, days-to-full) for the dashboard warning. */
  growth: StorageGrowth;
  /** Heap buffer cache-hit ratio 0..1 — retrieval-health glance. */
  heapHitRatio: number | null;
};

export async function loadStorageSummary(): Promise<StorageSummary> {
  const [dbBytes, tracked, history, heapHitRatio] = await Promise.all([
    databaseBytes(),
    trackedStats(),
    db
      .select({
        dbBytes: storageMetricSnapshot.dbBytes,
        trackedBytes: storageMetricSnapshot.trackedBytes,
      })
      .from(storageMetricSnapshot)
      .orderBy(asc(storageMetricSnapshot.ts)),
    heapCacheHitRatio(),
  ]);

  const totalBytes = dbBytes + tracked.trackedBytes;
  return {
    totalBytes,
    dbBytes,
    fileBytes: tracked.trackedBytes,
    fileCount: tracked.fileCount,
    trend: history.map((r) => r.dbBytes + r.trackedBytes),
    growth: await loadStorageGrowth(totalBytes),
    heapHitRatio,
  };
}
