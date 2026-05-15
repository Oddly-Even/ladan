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
import { Worker } from "bullmq";
import { redisConnection } from "@/lib/queue/connection";
import {
  FILE_INGEST_QUEUE,
  type FileIngestJobData,
} from "@/lib/queue/file-ingest-queue";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { logger } from "@/lib/logger";

const worker = new Worker<FileIngestJobData>(
  FILE_INGEST_QUEUE,
  async (job) => {
    const log = logger.child({ jobId: job.id, jobName: job.name });
    if (!job.data.uploadedFileId) {
      throw new Error("file-ingest job missing uploadedFileId");
    }
    log.info({ uploadedFileId: job.data.uploadedFileId }, "processing file");
    await processFileIngest(job.data.uploadedFileId);
  },
  {
    connection: redisConnection(),
    concurrency: 1,
  },
);

worker.on("ready", () => logger.info({ worker: "file-ingest" }, "ready"));
worker.on("failed", (job, err) => {
  const cause = (err as Error & { cause?: unknown }).cause;
  logger.error(
    {
      jobId: job?.id,
      err: err.message,
      cause:
        cause instanceof Error
          ? { message: cause.message, ...(cause as object) }
          : cause,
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
