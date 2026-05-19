#!/usr/bin/env bun
/**
 * BullMQ worker process — consumes the `crawl` queue.
 *
 * `run-once` jobs carry a pre-created `crawl_run` row id; `recurring` jobs
 * create the run row themselves (and enqueue a follow-up `run-once` so the
 * REST endpoints see exactly one run per scheduled tick).
 */
// MUST be the first import: the OTel SDK patches require() / module
// resolution as it boots, so anything imported before this line escapes
// instrumentation. No-op when OTEL_ENABLED is not "true".
import { register as registerOtel } from "@/lib/otel/bootstrap";
registerOtel();

import { eq } from "drizzle-orm";
import { Worker } from "bullmq";
import { redisConnection } from "@/lib/queue/connection";
import { CRAWL_QUEUE, cancelRepeating, type CrawlJobData } from "@/lib/queue/queues";
import { db } from "@/lib/db/client";
import { crawlSource } from "@/lib/db/schema";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { enqueueRun } from "@/lib/sources/crawl-runs";
import { crawlSourceHasCollectionLinks } from "@/lib/sources/crawl-sources";
import { logger } from "@/lib/logger";

const worker = new Worker<CrawlJobData>(
  CRAWL_QUEUE,
  async (job) => {
    const log = logger.child({ jobId: job.id, jobName: job.name });

    if (job.name === "recurring") {
      // Defensive: a recurring scheduler in Redis can outlive its
      // CrawlSource OR its Collection links. Either makes the upcoming
      // run pointless (no source to crawl, or no embedding model to pick).
      // Self-cancel rather than crashing every tick.
      const [exists] = await db
        .select({ id: crawlSource.id })
        .from(crawlSource)
        .where(eq(crawlSource.id, job.data.crawlSourceId))
        .limit(1);
      if (!exists) {
        log.warn(
          { crawlSourceId: job.data.crawlSourceId },
          "recurring tick for missing crawl_source; cancelling scheduler",
        );
        await cancelRepeating(job.data.crawlSourceId);
        return;
      }
      const linked = await crawlSourceHasCollectionLinks(job.data.crawlSourceId);
      if (!linked) {
        log.warn(
          { crawlSourceId: job.data.crawlSourceId },
          "recurring tick for orphan crawl_source (no Collection link); cancelling scheduler",
        );
        await cancelRepeating(job.data.crawlSourceId);
        return;
      }

      const run = await enqueueRun(job.data.crawlSourceId);
      log.info({ runId: run.id }, "recurring tick produced run-once job");
      return;
    }

    if (!job.data.runId) {
      throw new Error("run-once job missing runId");
    }
    log.info({ runId: job.data.runId }, "processing run");
    await processCrawlRun(job.data.runId);
  },
  {
    connection: redisConnection(),
    concurrency: 2,
  },
);

worker.on("ready", () => logger.info({ worker: "crawl" }, "ready"));
worker.on("failed", (job, err) => {
  // Include `cause` so drizzle's "Failed query: ..." wrapper doesn't hide the
  // underlying postgres error (sqlState / code / detail). Bit on Phase 1 of
  // the source-detail rollout where `42P01` was hidden behind a wrap.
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
