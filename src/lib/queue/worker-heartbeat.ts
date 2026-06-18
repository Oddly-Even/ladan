/**
 * Live worker-process registry behind the Systemstatus "Workers" table.
 *
 * Each BullMQ worker process calls `attachWorkerHeartbeat(worker, …)` once. It
 * registers a row in `worker_heartbeat`, refreshes `last_seen_at` (+ the
 * in-flight job label) on an interval and on job events, and deletes its row on
 * a clean shutdown. A SIGKILLed process can't clean up, so its row goes stale
 * and `loadWorkerHeartbeats` reports it as crashed — exactly the signal the
 * platform team wants. Not a time series: one row per live process.
 */
import os from "node:os";
import type { Worker } from "bullmq";
import { eq, lt, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { workerHeartbeat } from "@/lib/db/schema";
import { logger } from "@/lib/logger";

/** How often a live worker refreshes its row. */
const WRITE_MS = 10_000;
/** A row older than this with no refresh is a crashed process. */
const STALE_MS = 30_000;
/** Rows this stale are treated as gone (torn-down deploy) and pruned on read. */
const GONE_MS = 6 * 60 * 60_000;

export type WorkerHeartbeatRow = {
  workerId: string;
  role: string;
  pid: number;
  queueName: string;
  /** Label of the in-flight job, or null when idle. */
  currentJob: string | null;
  uptimeMs: number;
  /** No refresh within the staleness ceiling — the process is gone. */
  crashed: boolean;
};

export function attachWorkerHeartbeat<D>(
  worker: Worker<D>,
  opts: {
    role: string;
    queueName: string;
    /** Friendly label for the active job; falls back to `job.name`. */
    describeActive?: (data: D) => string | Promise<string>;
  },
): void {
  const pid = process.pid;
  const hostname = os.hostname();
  const workerId = `${opts.role}-${pid}@${hostname}`;
  let currentJob: string | null = null;

  const base = { role: opts.role, pid, hostname, queueName: opts.queueName };

  // Claim the id with a fresh started_at (handles pid reuse across reboots).
  const register = () =>
    db
      .insert(workerHeartbeat)
      .values({ workerId, ...base, currentJob: null })
      .onConflictDoUpdate({
        target: workerHeartbeat.workerId,
        set: { ...base, startedAt: sql`now()`, lastSeenAt: sql`now()`, currentJob: null },
      })
      .catch((err: unknown) => logger.warn({ err, workerId }, "worker heartbeat register failed"));

  const refresh = () =>
    db
      .update(workerHeartbeat)
      .set({ lastSeenAt: sql`now()`, currentJob })
      .where(eq(workerHeartbeat.workerId, workerId))
      .catch((err: unknown) => logger.warn({ err, workerId }, "worker heartbeat refresh failed"));

  void register();
  const interval = setInterval(() => void refresh(), WRITE_MS);

  worker.on("active", (job) => {
    void (async () => {
      try {
        currentJob = (await opts.describeActive?.(job.data)) ?? job.name;
      } catch {
        currentJob = job.name;
      }
      void refresh();
    })();
  });
  const clearJob = () => {
    currentJob = null;
    void refresh();
  };
  worker.on("completed", clearJob);
  worker.on("failed", clearJob);

  worker.on("closed", () => {
    clearInterval(interval);
    void db
      .delete(workerHeartbeat)
      .where(eq(workerHeartbeat.workerId, workerId))
      .catch(() => {});
  });
}

/** All known worker processes, newest-deploy-pruned, with uptime + crash state. */
export async function loadWorkerHeartbeats(): Promise<WorkerHeartbeatRow[]> {
  const now = Date.now();
  await db
    .delete(workerHeartbeat)
    .where(lt(workerHeartbeat.lastSeenAt, new Date(now - GONE_MS)))
    .catch(() => {});

  const rows = await db
    .select()
    .from(workerHeartbeat)
    .orderBy(workerHeartbeat.role, workerHeartbeat.startedAt);

  return rows.map((r) => ({
    workerId: r.workerId,
    role: r.role,
    pid: r.pid,
    queueName: r.queueName,
    currentJob: r.currentJob,
    uptimeMs: now - r.startedAt.getTime(),
    crashed: now - r.lastSeenAt.getTime() > STALE_MS,
  }));
}
