/**
 * Disk-headroom projection for the operator surfaces.
 *
 * Primary source: a live `statfs` of the host volume bind-mounted into the
 * container (`./disk`) — real total/used/free. Fallback when no statfs path is
 * mounted: the configured `STORAGE_DISK_CAPACITY_BYTES` ceiling compared against
 * the app's *logical* footprint (db + tracked files), which ignores the OS/image
 * baseline and so reads optimistically. Either way the fill *rate* comes from
 * the `storage_metric_snapshot` growth of the app footprint.
 */
import { asc } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { storageMetricSnapshot } from "@/lib/db/schema";
import { loadConfig } from "@/lib/config";
import { diskStats } from "./disk";

export type StorageGrowth = {
  /** App-footprint growth, bytes/day, from oldest→newest snapshot. Null with <2. */
  bytesPerDay: number | null;
  /** Filesystem total (statfs) or the configured ceiling; null when neither. */
  capacityBytes: number | null;
  /** Real disk used (statfs) or the app's logical footprint (configured fallback). */
  usedBytes: number | null;
  freeBytes: number | null;
  /** 0..1 of capacity used; null when no capacity source. */
  pctUsed: number | null;
  /** Projected days until the disk fills at the current footprint growth rate. */
  daysToFull: number | null;
  /** How capacity was determined, for the UI hint. */
  source: "disk" | "configured" | "none";
};

export async function loadStorageGrowth(appFootprintBytes: number): Promise<StorageGrowth> {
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

  const daysToFull = (freeBytes: number): number | null =>
    bytesPerDay && bytesPerDay > 0 ? Math.max(0, freeBytes / bytesPerDay) : null;

  // Preferred: real filesystem stats from the mounted host path.
  const disk = diskStats();
  if (disk) {
    return {
      bytesPerDay,
      capacityBytes: disk.totalBytes,
      usedBytes: disk.usedBytes,
      freeBytes: disk.freeBytes,
      pctUsed: disk.totalBytes > 0 ? disk.usedBytes / disk.totalBytes : null,
      daysToFull: daysToFull(disk.freeBytes),
      source: "disk",
    };
  }

  // Fallback: configured ceiling vs the app's logical footprint.
  const cap = loadConfig().STORAGE_DISK_CAPACITY_BYTES;
  if (cap > 0) {
    const free = Math.max(0, cap - appFootprintBytes);
    return {
      bytesPerDay,
      capacityBytes: cap,
      usedBytes: appFootprintBytes,
      freeBytes: free,
      pctUsed: appFootprintBytes / cap,
      daysToFull: daysToFull(free),
      source: "configured",
    };
  }

  return {
    bytesPerDay,
    capacityBytes: null,
    usedBytes: null,
    freeBytes: null,
    pctUsed: null,
    daysToFull: null,
    source: "none",
  };
}
