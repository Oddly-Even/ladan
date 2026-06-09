/**
 * Real local-disk usage via `statfs` of a host directory bind-mounted read-only
 * into the container (on the filesystem backing Postgres + MinIO data). This is
 * how the app observes true total/used/free — it can't otherwise (separate
 * container volumes, no SQL for free space). Returns null when no path is
 * configured/mounted (e.g. local dev), so callers fall back to the configured
 * capacity ceiling or to growth-rate-only.
 */
import { statfsSync } from "node:fs";
import { loadConfig } from "@/lib/config";

export type DiskStats = { totalBytes: number; freeBytes: number; usedBytes: number };

export function diskStats(): DiskStats | null {
  const path = loadConfig().STORAGE_DISK_STATFS_PATH;
  if (!path) return null;
  try {
    const s = statfsSync(path);
    // `bavail` is space available to non-root — the honest free figure; `blocks`
    // is the filesystem total. Both in `bsize` units.
    const totalBytes = s.bsize * s.blocks;
    const freeBytes = s.bsize * s.bavail;
    return { totalBytes, freeBytes, usedBytes: Math.max(0, totalBytes - freeBytes) };
  } catch {
    return null; // path not mounted / unreadable — degrade to no disk stats
  }
}
