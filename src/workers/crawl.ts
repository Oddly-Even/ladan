#!/usr/bin/env bun
/**
 * BullMQ worker process — consumes the `crawl` queue.
 *
 * Two job kinds:
 *  - `run-once`: process one pre-created `crawl_run` row. Enqueued by the
 *    manual `POST .../runs` endpoint AND by the deployment-wide sweep tick.
 *  - `sweep`: the refresh sweep. Scans for sources whose `next_refresh_at`
 *    has passed and enqueues `run-once` jobs for each.
 */
// MUST be the first import: the OTel SDK patches require() / module
// resolution as it boots, so anything imported before this line escapes
// instrumentation. No-op when OTEL_ENABLED is not "true".
import { register as registerOtel } from "@/lib/otel/bootstrap";
registerOtel();

import { Worker } from "bullmq";
import { loadConfig } from "@/lib/config";
import { redisConnection } from "@/lib/queue/connection";
import { CRAWL_QUEUE, crawlQueue, type CrawlJobData } from "@/lib/queue/queues";
import { registerRefreshSweep, runRefreshSweep } from "@/lib/queue/refresh-sweep";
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

await cleanupLegacyRecurringSchedulers();
await registerRefreshSweep();
logger.info({ scheduler: "refresh-sweep" }, "registered");

const worker = new Worker<CrawlJobData>(
  CRAWL_QUEUE,
  async (job) => {
    const log = logger.child({ jobId: job.id, jobName: job.name });

    if (job.name === "sweep") {
      const { enqueued } = await runRefreshSweep();
      log.info({ enqueued }, "sweep tick enqueued run-once jobs");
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
    connection: redisConnection(),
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

const shutdown = async () => {
  logger.info("worker: shutting down");
  await worker.close();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
