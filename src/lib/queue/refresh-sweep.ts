/**
 * Deployment-wide refresh sweep.
 *
 * One BullMQ repeatable job (`refresh-sweep`, every 1 min) ticks the
 * sweep handler. The handler scans for `crawl_source` rows whose
 * `next_refresh_at` has passed and enqueues a `run-once` job per match.
 *
 * Cadence shape: every source's `next_refresh_at` is set to
 * `NOW() + refresh_interval_minutes + jitter(0, 30min)` after each
 * crawl completes (terminal outcome, success or failure). Newly inserted
 * sources get `NOW() + jitter(0, 30min)` so the first sweep picks them
 * up promptly. The per-source gate prevents thrashing — a 1-min tick is
 * cheap because most sources are not yet due.
 *
 * No per-tick LIMIT — BullMQ worker `concurrency` is the actual
 * backpressure mechanism. If 5000 sources are overdue, the queue
 * buffers them and the worker drains at its configured rate.
 */
import { and, eq, lte, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  crawlRun,
  crawlSource,
  dataSource,
  queueMetricSnapshot,
  uploadedFile,
} from "@/lib/db/schema";
import { enqueueRun } from "@/lib/sources/crawl-runs";
import { recoverOrphanedEvalRuns } from "@/lib/eval/orphans";
import { recordAudit } from "@/lib/audit/recorder";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";
import { recordStorageSnapshot } from "@/lib/storage-metrics/snapshot";
import { crawlQueue } from "./queues";
import { enqueueDatasetPull, fileIngestQueue } from "./file-ingest-queue";

// Exported so the storage-page pre-count (`countRecoverableOrphans`) can mirror
// these WHERE-clause cutoffs exactly and never drift from what the sweep acts on.
export const ORPHAN_RUNNING_CEILING_MS = 2 * 60 * 60_000; // 2 hours
export const ORPHAN_QUEUED_CEILING_MS = 30 * 60_000; // 30 minutes
export const STALE_FILE_CEILING_MS = 30 * 60_000; // 30 minutes

const SWEEP_SCHEDULER_ID = "refresh-sweep";
const SWEEP_INTERVAL_MS = 60_000;

const STORAGE_SWEEP_SCHEDULER_ID = "storage-sweep";
export const STORAGE_SWEEP_JOB_NAME = "storage-sweep";

/**
 * Register (or upsert) the repeatable scheduler. Idempotent — safe to call
 * on every worker startup.
 */
export async function registerRefreshSweep(): Promise<void> {
  await crawlQueue().upsertJobScheduler(
    SWEEP_SCHEDULER_ID,
    { every: SWEEP_INTERVAL_MS, immediately: false },
    { name: "sweep", data: { crawlSourceId: "" } },
  );
}

/**
 * Register the platform-storage snapshot scheduler. Separate from the 1-min
 * refresh sweep because its S3 `ListObjectsV2` walk is O(objects); cadence is
 * `STORAGE_SWEEP_INTERVAL_MS` (default 6h). Idempotent.
 */
export async function registerStorageSweep(): Promise<void> {
  await crawlQueue().upsertJobScheduler(
    STORAGE_SWEEP_SCHEDULER_ID,
    { every: loadConfig().STORAGE_SWEEP_INTERVAL_MS, immediately: false },
    { name: STORAGE_SWEEP_JOB_NAME, data: { crawlSourceId: "" } },
  );
}

/**
 * `storage-sweep` tick handler — writes one `storage_metric_snapshot` row.
 * Fail-soft: a measurement error is logged but never fails the worker (the
 * meter is observability, not a crawl-critical path).
 */
export async function runStorageSweep(): Promise<void> {
  await recordStorageSnapshot();
}

/**
 * Tick handler. Called by the worker when a `sweep` job fires.
 * Selects overdue sources and enqueues run-once jobs for them.
 */
export async function recoverOrphanedRuns(): Promise<number> {
  const runningCutoff = new Date(Date.now() - ORPHAN_RUNNING_CEILING_MS);
  const queuedCutoff = new Date(Date.now() - ORPHAN_QUEUED_CEILING_MS);
  const orphans = await db
    .select({ id: crawlRun.id, crawlSourceId: crawlRun.crawlSourceId })
    .from(crawlRun)
    .where(
      or(
        and(eq(crawlRun.status, "running"), lte(crawlRun.startedAt, runningCutoff)),
        and(eq(crawlRun.status, "queued"), lte(crawlRun.createdAt, queuedCutoff)),
      ),
    );

  for (const orphan of orphans) {
    await db
      .update(crawlRun)
      .set({
        status: "failed",
        finishedAt: new Date(),
        error: "Orphaned: exceeded maximum run duration without completion",
      })
      .where(eq(crawlRun.id, orphan.id));

    await db
      .update(crawlSource)
      .set({
        nextRefreshAt: sql`NOW() + interval '15 minutes' + (random() * interval '15 minutes')`,
      })
      .where(eq(crawlSource.id, orphan.crawlSourceId));

    await recordAudit({
      action: "crawl.run.orphan-recovered",
      actorKind: "worker",
      actorRef: "refresh-sweep",
      targetType: "crawl_run",
      targetId: orphan.id,
      params: { crawlSourceId: orphan.crawlSourceId },
      result: "ok",
    });
  }

  return orphans.length;
}

export async function recoverStaleFiles(): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_FILE_CEILING_MS);
  const staleFiles = await db
    .select({ id: uploadedFile.id })
    .from(uploadedFile)
    .where(
      and(
        or(eq(uploadedFile.status, "processing"), eq(uploadedFile.status, "queued")),
        lte(uploadedFile.createdAt, cutoff),
      ),
    );

  for (const f of staleFiles) {
    await db
      .update(uploadedFile)
      .set({
        status: "failed",
        error: "Stale: exceeded maximum processing time",
        processedAt: new Date(),
      })
      .where(eq(uploadedFile.id, f.id));
  }

  return staleFiles.length;
}

async function recordQueueSnapshots(): Promise<void> {
  const config = loadConfig();
  const queues = [
    { queue: crawlQueue(), name: "crawl", maxConcurrency: config.CRAWL_WORKER_CONCURRENCY },
    {
      queue: fileIngestQueue(),
      name: "file-ingest",
      maxConcurrency: config.FILE_INGEST_WORKER_CONCURRENCY,
    },
  ] as const;

  const rows = await Promise.all(
    queues.map(async ({ queue, name, maxConcurrency }) => ({
      queueName: name,
      activeCount: await queue.getActiveCount(),
      waitingCount: await queue.getWaitingCount(),
      delayedCount: await queue.getDelayedCount(),
      failedCount: await queue.getFailedCount(),
      completedCount: await queue.getCompletedCount(),
      maxConcurrency,
    })),
  );

  await db.insert(queueMetricSnapshot).values(rows);
  await db
    .delete(queueMetricSnapshot)
    .where(lte(queueMetricSnapshot.ts, sql`NOW() - INTERVAL '30 days'`));
}

export async function runRefreshSweep(): Promise<{ enqueued: number }> {
  const log = logger.child({ component: "refresh-sweep" });

  const orphansRecovered = await recoverOrphanedRuns();
  if (orphansRecovered > 0) {
    log.info({ orphansRecovered }, "recovered orphaned runs");
  }

  const staleFilesRecovered = await recoverStaleFiles();
  if (staleFilesRecovered > 0) {
    log.info({ staleFilesRecovered }, "recovered stale file-ingest jobs");
  }

  const evalOrphansRecovered = await recoverOrphanedEvalRuns().catch((err) => {
    log.warn({ err }, "eval orphan recovery failed");
    return 0;
  });
  if (evalOrphansRecovered > 0) {
    log.info({ evalOrphansRecovered }, "recovered orphaned eval runs");
  }

  const stale = await db
    .select({ id: crawlSource.id })
    .from(crawlSource)
    .where(
      and(
        lte(crawlSource.nextRefreshAt, new Date()),
        eq(crawlSource.paused, false),
        // Manual sources are crawled only on demand — never by the sweep.
        eq(crawlSource.autoRefresh, true),
      ),
    );

  for (const s of stale) {
    await enqueueRun(s.id);
  }

  // Due dataset sources — same cadence shape as crawls (`next_refresh_at`
  // bumped by the pull handler after every pull, success or failure). The
  // coalescing jobId makes a tick racing a manual "pull now" harmless.
  const dueDatasets = await db
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(
      and(
        eq(dataSource.kind, "dataset"),
        lte(dataSource.nextRefreshAt, new Date()),
        eq(dataSource.paused, false),
      ),
    );
  for (const s of dueDatasets) {
    await enqueueDatasetPull(s.id);
  }

  await recordQueueSnapshots().catch((err) =>
    log.warn({ err }, "failed to record queue metric snapshot"),
  );

  log.info({ enqueued: stale.length, datasetPulls: dueDatasets.length }, "sweep tick complete");
  return { enqueued: stale.length };
}
