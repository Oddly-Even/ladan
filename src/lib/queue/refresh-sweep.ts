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
import { crawlRun, crawlSource, uploadedFile } from "@/lib/db/schema";
import { enqueueRun } from "@/lib/sources/crawl-runs";
import { recordAudit } from "@/lib/audit/recorder";
import { logger } from "@/lib/logger";
import { crawlQueue } from "./queues";

const ORPHAN_RUNNING_CEILING_MS = 2 * 60 * 60_000; // 2 hours
const ORPHAN_QUEUED_CEILING_MS = 30 * 60_000; // 30 minutes
const STALE_FILE_CEILING_MS = 30 * 60_000; // 30 minutes

const SWEEP_SCHEDULER_ID = "refresh-sweep";
const SWEEP_INTERVAL_MS = 60_000;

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
 * Tick handler. Called by the worker when a `sweep` job fires.
 * Selects overdue sources and enqueues run-once jobs for them.
 */
async function recoverOrphanedRuns(): Promise<number> {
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

async function recoverStaleFiles(): Promise<number> {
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

  const stale = await db
    .select({ id: crawlSource.id })
    .from(crawlSource)
    .where(and(lte(crawlSource.nextRefreshAt, new Date()), eq(crawlSource.paused, false)));

  for (const s of stale) {
    await enqueueRun(s.id);
  }

  log.info({ enqueued: stale.length }, "sweep tick complete");
  return { enqueued: stale.length };
}
