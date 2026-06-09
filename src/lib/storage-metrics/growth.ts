/**
 * Disk-headroom projection from a live `statfs` of the host volume bind-mounted
 * into the container (`./disk`). Reports real total/used/free, and splits the
 * used space into the app's own data (Postgres + object store) vs everything
 * else on the filesystem — OS, Docker images/layers, the swapfile, logs — so the
 * operator can see how much headroom is actually theirs to grow into. Returns
 * all-null disk fields when no statfs path is mounted (e.g. local dev); the fill
 * *rate* still comes from the `storage_metric_snapshot` growth of the app data.
 */
import { asc } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { storageMetricSnapshot } from "@/lib/db/schema";
import { diskStats } from "./disk";

export type StorageGrowth = {
  /** App-data growth, bytes/day, from oldest→newest snapshot. Null with <2. */
  bytesPerDay: number | null;
  /** Filesystem total; null when no statfs path is mounted. */
  capacityBytes: number | null;
  /** Real disk used (whole filesystem). */
  usedBytes: number | null;
  freeBytes: number | null;
  /** The app's own footprint: Postgres database + tracked object-store bytes. */
  appDataBytes: number | null;
  /** Non-app filesystem usage (OS, Docker images, swapfile, logs) = used − appData. */
  systemBytes: number | null;
  /** 0..1 of the whole filesystem used. */
  pctUsed: number | null;
  /** Projected days until the disk fills at the current app-data growth rate. */
  daysToFull: number | null;
};

export async function loadStorageGrowth(appDataBytes: number): Promise<StorageGrowth> {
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

  const disk = diskStats();
  if (!disk) {
    return {
      bytesPerDay,
      capacityBytes: null,
      usedBytes: null,
      freeBytes: null,
      appDataBytes: null,
      systemBytes: null,
      pctUsed: null,
      daysToFull: null,
    };
  }

  return {
    bytesPerDay,
    capacityBytes: disk.totalBytes,
    usedBytes: disk.usedBytes,
    freeBytes: disk.freeBytes,
    appDataBytes,
    // used − app data ≈ the OS/Docker/swap baseline. Clamped: pg_database_size
    // and tracked bytes are logical estimates that can slightly exceed the real
    // on-disk footprint, which would otherwise drive this negative.
    systemBytes: Math.max(0, disk.usedBytes - appDataBytes),
    pctUsed: disk.totalBytes > 0 ? disk.usedBytes / disk.totalBytes : null,
    daysToFull: bytesPerDay && bytesPerDay > 0 ? Math.max(0, disk.freeBytes / bytesPerDay) : null,
  };
}
