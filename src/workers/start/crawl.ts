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
import { loadConfig } from "@/lib/config";
import { redisConnection } from "@/lib/queue/connection";
import { CRAWL_QUEUE, crawlQueue, type CrawlJobData } from "@/lib/queue/queues";
import {
  registerRefreshSweep,
  registerStorageSweep,
  runRefreshSweep,
  runStorageSweep,
  STORAGE_SWEEP_JOB_NAME,
} from "@/lib/queue/refresh-sweep";
import { processCrawlRun } from "@/lib/indexer/process-run";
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

export async function startCrawlWorker(): Promise<Worker<CrawlJobData>> {
  await cleanupLegacyRecurringSchedulers();
  await registerRefreshSweep();
  await registerStorageSweep();
  logger.info({ schedulers: ["refresh-sweep", "storage-sweep"] }, "registered");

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
      await processCrawlRun(job.data.runId, {
        force: job.data.force,
        attemptNumber: job.attemptsMade,
      });
    },
    {
      connection: redisConnection().duplicate(),
      concurrency: loadConfig().CRAWL_WORKER_CONCURRENCY,
      lockDuration: 300_000,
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

  return worker;
}
