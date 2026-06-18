/**
 * Factory for the `crawl`-queue BullMQ worker.
 *
 * Side-effect-free: it builds and returns the `Worker` (after one-time
 * scheduler setup) but registers neither the OTel SDK nor signal handlers —
 * those belong to the entrypoint that calls it (`src/workers/crawl.ts` for the
 * standalone role, `src/workers/all.ts` for the combined `worker-all` role).
 *
 * The worker gets its OWN Redis connection via `.duplicate()`: BullMQ's
 * blocking consumers can't share a connection, so when `worker-all` runs four
 * of these factories in one process each must have a dedicated connection.
 */
import { Worker } from "bullmq";
import { eq, inArray } from "drizzle-orm";
import { loadConfig } from "@/lib/config";
import { db } from "@/lib/db/client";
import { crawlRun, crawlSource } from "@/lib/db/schema";
import { redisConnection } from "@/lib/queue/connection";
import { CRAWL_QUEUE, crawlQueue, enqueueRunOnce, type CrawlJobData } from "@/lib/queue/queues";
import {
  registerRefreshSweep,
  registerStorageSweep,
  runRefreshSweep,
  runStorageSweep,
  STORAGE_SWEEP_JOB_NAME,
} from "@/lib/queue/refresh-sweep";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { OrphanedJobError } from "@/lib/queue/orphaned-job";
import { attachWorkerHeartbeat } from "@/lib/queue/worker-heartbeat";
import { logger } from "@/lib/logger";

/**
 * Drop any stale per-source `recurring-*` schedulers left over from the
 * pre-sweep cadence model. One-time idempotent cleanup; safe to run every
 * startup. Once every deployment has been upgraded past this commit, this
 * loop is a no-op.
 */
async function cleanupLegacyRecurringSchedulers(): Promise<void> {
  const schedulers = await crawlQueue().getJobSchedulers();
  let removed = 0;
  for (const s of schedulers) {
    if (s.key.startsWith("recurring-")) {
      await crawlQueue().removeJobScheduler(s.key);
      removed += 1;
    }
  }
  if (removed > 0) {
    logger.info({ removed }, "removed legacy recurring schedulers");
  }
}

// BullMQ job states that mean "the queue still owns this job" — leave those to
// the worker / stalled-checker. Anything else (failed, completed, or no job at
// all) for a still-`running` run is an orphan to re-enqueue.
const LIVE_JOB_STATES = new Set([
  "active",
  "waiting",
  "waiting-children",
  "prioritized",
  "delayed",
]);

/**
 * Re-enqueue crawl runs orphaned by a hard restart: a run row still `queued` or
 * `running` whose BullMQ job is gone or terminal — the worker was SIGKILLed
 * mid-job (deploy) and the job either exhausted its stalled-recovery or was
 * lost. `processCrawlRun` resumes from `crawl_run_page`, so re-running continues
 * rather than restarts. Jobs still active/waiting/delayed are left to BullMQ's
 * stalled-checker, which reclaims them once the (now short) lock expires.
 *
 * Distinct from the refresh sweep's `recoverOrphanedRuns`, which gives up on a
 * run still `running` past a 2 h ceiling (marks it failed + re-crawls fresh).
 * This resumes promptly at boot, well inside that ceiling, so a deploy doesn't
 * cost a full re-crawl. `processCrawlRun` keeps the original `startedAt` on
 * resume, so the ceiling still bounds total wall-time across resumes.
 */
export async function resumeOrphanedRuns(): Promise<void> {
  const rows = await db
    .select({ id: crawlRun.id, crawlSourceId: crawlRun.crawlSourceId })
    .from(crawlRun)
    .where(inArray(crawlRun.status, ["queued", "running"]));
  let recovered = 0;
  for (const run of rows) {
    const job = await crawlQueue().getJob(`run-${run.id}`);
    if (job && LIVE_JOB_STATES.has(await job.getState())) continue;
    // BullMQ won't re-add an id that still exists (terminal job), so drop it first.
    if (job) await job.remove();
    await enqueueRunOnce(run.crawlSourceId, run.id);
    recovered += 1;
  }
  if (recovered > 0) logger.info({ recovered }, "re-enqueued orphaned crawl runs");
}

export async function startCrawlWorker(): Promise<Worker<CrawlJobData>> {
  await cleanupLegacyRecurringSchedulers();
  await registerRefreshSweep();
  await registerStorageSweep();
  logger.info({ schedulers: ["refresh-sweep", "storage-sweep"] }, "registered");
  // Best-effort: a transient DB hiccup here must not stop the worker booting.
  await resumeOrphanedRuns().catch((err: unknown) =>
    logger.warn({ err }, "resumeOrphanedRuns failed at startup"),
  );

  const worker = new Worker<CrawlJobData>(
    CRAWL_QUEUE,
    async (job) => {
      const log = logger.child({ jobId: job.id, jobName: job.name });

      if (job.name === "sweep") {
        const { enqueued } = await runRefreshSweep();
        log.info({ enqueued }, "sweep tick enqueued run-once jobs");
        return;
      }

      if (job.name === STORAGE_SWEEP_JOB_NAME) {
        await runStorageSweep();
        log.info("storage sweep recorded snapshot");
        return;
      }

      if (!job.data.runId) {
        throw new Error("run-once job missing runId");
      }
      log.info({ runId: job.data.runId, force: job.data.force ?? false }, "processing run");
      try {
        await processCrawlRun(job.data.runId, {
          force: job.data.force,
          attemptNumber: job.attemptsMade,
        });
      } catch (err) {
        // The run (or its source) was deleted out from under the job — retrying
        // can never succeed, so ack-and-drop instead of parking it in `failed`.
        if (err instanceof OrphanedJobError) {
          log.warn({ err: err.message }, "discarding orphaned crawl job");
          return;
        }
        throw err;
      }
    },
    {
      connection: redisConnection().duplicate(),
      concurrency: loadConfig().CRAWL_WORKER_CONCURRENCY,
      // A SIGKILLed worker (deploy) leaves its job `active` with a held lock;
      // the stalled-checker can only reclaim it after the lock expires. Keep the
      // lock short for fast recovery — it auto-renews every lockDuration/2 while
      // the worker lives, and the crawl pipeline is fully async so it never
      // blocks the event loop that long — and allow several stalls so a long
      // crawl survives repeated deploys instead of being failed after one.
      lockDuration: 60_000,
      stalledInterval: 30_000,
      maxStalledCount: 5,
    },
  );

  worker.on("ready", () => logger.info({ worker: "crawl" }, "ready"));
  worker.on("failed", (job, err) => {
    // Include `cause` so drizzle's "Failed query: ..." wrapper doesn't hide the
    // underlying postgres error (sqlState / code / detail).
    const cause = (err as Error & { cause?: unknown }).cause;
    logger.error(
      {
        jobId: job?.id,
        err: err.message,
        cause: cause instanceof Error ? { message: cause.message, ...(cause as object) } : cause,
      },
      "job failed",
    );
  });

  attachWorkerHeartbeat(worker, {
    role: "crawl",
    queueName: CRAWL_QUEUE,
    describeActive: async (data) => {
      if (!data.crawlSourceId) return "—";
      const [row] = await db
        .select({ url: crawlSource.url })
        .from(crawlSource)
        .where(eq(crawlSource.id, data.crawlSourceId))
        .limit(1);
      if (!row) return data.crawlSourceId.slice(0, 8);
      try {
        return new URL(row.url).host.replace(/^www\./, "");
      } catch {
        return row.url;
      }
    },
  });

  return worker;
}
