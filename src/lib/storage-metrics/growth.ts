/**
 * Disk-headroom projection for the operator surfaces. The app can't read the
 * host volume's free space (Postgres + MinIO live in separate container volumes
 * and there is no SQL for free disk), so the deploy sets
 * `STORAGE_DISK_CAPACITY_BYTES` to the host filesystem size and we project
 * against it: current local footprint (DB + tracked files) vs capacity, and
 * days-to-full from the `storage_metric_snapshot` growth rate. Without a
 * configured capacity we still report the growth rate.
 */
import { asc } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { storageMetricSnapshot } from "@/lib/db/schema";
import { loadConfig } from "@/lib/config";

export type StorageGrowth = {
  /** Local footprint growth, bytes/day, from oldest→newest snapshot. Null with <2. */
  bytesPerDay: number | null;
  /** Configured host-disk capacity; null when unset (no projection). */
  capacityBytes: number | null;
  /** 0..1 of capacity currently used (db + tracked files); null without capacity. */
  pctUsed: number | null;
  /** Projected days until the disk fills at the current rate; null if not shrinking-room. */
  daysToFull: number | null;
};

export async function loadStorageGrowth(currentTotalBytes: number): Promise<StorageGrowth> {
  const cap = loadConfig().STORAGE_DISK_CAPACITY_BYTES;
  const capacityBytes = cap > 0 ? cap : null;

  const rows = await db
    .select({
      ts: storageMetricSnapshot.ts,
      dbBytes: storageMetricSnapshot.dbBytes,
      trackedBytes: storageMetricSnapshot.trackedBytes,
    })
    .from(storageMetricSnapshot)
    .orderBy(asc(storageMetricSnapshot.ts));

  let bytesPerDay: number | null = null;
  const first = rows[0];
  const last = rows[rows.length - 1];
  if (first && last && last !== first) {
    const days = (last.ts.getTime() - first.ts.getTime()) / 86_400_000;
    if (days > 0) {
      const delta =
        Number(last.dbBytes) +
        Number(last.trackedBytes) -
        (Number(first.dbBytes) + Number(first.trackedBytes));
      bytesPerDay = delta / days;
    }
  }

  const pctUsed = capacityBytes ? currentTotalBytes / capacityBytes : null;
  const daysToFull =
    capacityBytes && bytesPerDay && bytesPerDay > 0
      ? Math.max(0, (capacityBytes - currentTotalBytes) / bytesPerDay)
      : null;

  return { bytesPerDay, capacityBytes, pctUsed, daysToFull };
}
