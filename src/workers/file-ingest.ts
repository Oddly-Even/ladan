#!/usr/bin/env bun
/**
 * BullMQ worker for the `file-ingest` queue.
 *
 * Job payload: `{ uploadedFileId }`. The orchestration logic lives in
 * `src/lib/files/process-file-ingest.ts` so the same code path can be
 * exercised from integration tests without booting the queue.
 *
 * Concurrency 1: PDF extraction + per-chunk embedding round-trips both
 * burn CPU/network; one at a time keeps peaks bounded. Concurrency can
 * bump when the operator swaps in a network-bound cloud parser via the
 * extractor registry.
 */
// MUST be the first import — see the comment in `src/workers/crawl.ts`.
import { register as registerOtel } from "@/lib/otel/bootstrap";
registerOtel();

import { Worker } from "bullmq";
import { loadConfig } from "@/lib/config";
import { redisConnection } from "@/lib/queue/connection";
import {
  FILE_INGEST_QUEUE,
  FILE_INGEST_JOB,
  CRAWL_FILE_JOB,
  MCP_CLEANUP_JOB,
  STAGED_CLEANUP_JOB,
  scheduleMcpCleanup,
  scheduleStagedCleanup,
  type FileIngestJobData,
} from "@/lib/queue/file-ingest-queue";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { processCrawlFile } from "@/lib/indexer/process-crawl-file";
import { cleanupExpiredMcpFiles } from "@/lib/files/mcp-cleanup";
import { cleanupExpiredStagedFiles } from "@/lib/files/staged-cleanup";
import { logger } from "@/lib/logger";

const worker = new Worker<FileIngestJobData>(
  FILE_INGEST_QUEUE,
  async (job) => {
    const log = logger.child({ jobId: job.id, jobName: job.name });
    if (job.name === MCP_CLEANUP_JOB) {
      log.info("running mcp cleanup pass");
      const r = await cleanupExpiredMcpFiles();
      log.info(r, "mcp cleanup done");
      return;
    }
    if (job.name === STAGED_CLEANUP_JOB) {
      log.info("running staged cleanup pass");
      const r = await cleanupExpiredStagedFiles();
      log.info(r, "staged cleanup done");
      return;
    }
    if (job.name === FILE_INGEST_JOB || job.name === "ingest") {
      if (!job.data.uploadedFileId) {
        throw new Error("file-ingest job missing uploadedFileId");
      }
      log.info({ uploadedFileId: job.data.uploadedFileId }, "processing file");
      await processFileIngest(job.data.uploadedFileId);
      return;
    }
    if (job.name === CRAWL_FILE_JOB) {
      if (!job.data.crawlFile) {
        throw new Error("crawl-file job missing crawlFile data");
      }
      log.info({ fileUrl: job.data.crawlFile.fileUrl }, "processing crawled file");
      await processCrawlFile(job.data.crawlFile);
      return;
    }
    log.warn({ jobName: job.name }, "unknown job kind; skipping");
  },
  {
    connection: redisConnection(),
    concurrency: loadConfig().FILE_INGEST_WORKER_CONCURRENCY,
  },
);

worker.on("ready", async () => {
  logger.info({ worker: "file-ingest" }, "ready");
  try {
    await scheduleMcpCleanup();
    await scheduleStagedCleanup();
    logger.info("mcp + staged cleanup schedulers registered");
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : err },
      "failed to register cleanup schedulers",
    );
  }
});
worker.on("failed", (job, err) => {
  const cause = (err as Error & { cause?: unknown }).cause;
  logger.error(
    {
      jobId: job?.id,
      err: err.message,
      cause: cause instanceof Error ? { message: cause.message, ...(cause as object) } : cause,
    },
    "file-ingest job failed",
  );
});

const shutdown = async () => {
  logger.info("file-ingest worker: shutting down");
  await worker.close();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
