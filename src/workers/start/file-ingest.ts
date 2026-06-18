/**
 * Factory for the `file-ingest`-queue BullMQ worker.
 *
 * Side-effect-free (see `src/workers/start/crawl.ts` for the rationale): builds
 * and returns the `Worker`, registering the mcp/staged cleanup schedulers on
 * its `ready` event. The worker gets its own `.duplicate()` Redis connection.
 *
 * Concurrency 1: PDF extraction + per-chunk embedding round-trips both burn
 * CPU/network; one at a time keeps peaks bounded. Concurrency can bump when the
 * operator swaps in a network-bound cloud parser via the extractor registry.
 */
import { Worker } from "bullmq";
import { loadConfig } from "@/lib/config";
import { redisConnection } from "@/lib/queue/connection";
import {
  FILE_INGEST_QUEUE,
  FILE_INGEST_JOB,
  TRANSCRIBE_AUDIO_JOB,
  CRAWL_FILE_JOB,
  MCP_CLEANUP_JOB,
  OTEL_CLEANUP_JOB,
  PII_BACKFILL_JOB,
  PII_REMASK_JOB,
  STAGED_CLEANUP_JOB,
  PUSH_DRAIN_JOB,
  PUSH_SWEEP_JOB,
  DATASET_PULL_JOB,
  enqueuePiiRemask,
  PII_REMASK_BOOT_DELAY_MS,
  scheduleMcpCleanup,
  scheduleOtelCleanup,
  scheduleStagedCleanup,
  schedulePushSweep,
  type FileIngestJobData,
} from "@/lib/queue/file-ingest-queue";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { processAudioTranscription } from "@/lib/files/process-audio-transcription";
import { processCrawlFile } from "@/lib/indexer/process-crawl-file";
import { processPushIngest, sweepPendingPushSources } from "@/lib/data-sources/process-push-ingest";
import { processDatasetPull } from "@/lib/data-sources/process-dataset-pull";
import { cleanupExpiredMcpFiles } from "@/lib/files/mcp-cleanup";
import { cleanupExpiredStagedFiles } from "@/lib/files/staged-cleanup";
import { backfillPiiCounts } from "@/lib/pii/backfill";
import { remaskDocuments } from "@/lib/pii/remask";
import { purgeExpiredOtel } from "@/lib/otel/store";
import { attachWorkerHeartbeat } from "@/lib/queue/worker-heartbeat";
import { logger } from "@/lib/logger";

export function startFileIngestWorker(): Worker<FileIngestJobData> {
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
      if (job.name === OTEL_CLEANUP_JOB) {
        const r = await purgeExpiredOtel();
        if (r.spans > 0 || r.logs > 0) log.info(r, "otel retention purge done");
        return;
      }
      if (job.name === PUSH_SWEEP_JOB) {
        const r = await sweepPendingPushSources();
        if (r.sources > 0) log.info(r, "push sweep re-enqueued pending sources");
        return;
      }
      if (job.name === PII_REMASK_JOB) {
        // Always logged — a silent no-op pass is indistinguishable from a
        // pass that never ran (which bit us once during a deploy handover).
        const r = await remaskDocuments();
        log.info(r, "pii remask pass done");
        return;
      }
      if (job.name === PII_BACKFILL_JOB) {
        const r = await backfillPiiCounts();
        log.info(r, "pii backfill pass done");
        return;
      }
      if (job.name === PUSH_DRAIN_JOB) {
        if (!job.data.dataSourceId) {
          throw new Error("push-drain job missing dataSourceId");
        }
        log.info({ dataSourceId: job.data.dataSourceId }, "draining push source");
        const r = await processPushIngest(job.data.dataSourceId);
        log.info(r, "push drain done");
        return;
      }
      if (job.name === DATASET_PULL_JOB) {
        if (!job.data.dataSourceId) {
          throw new Error("dataset-pull job missing dataSourceId");
        }
        log.info({ dataSourceId: job.data.dataSourceId }, "pulling dataset source");
        const r = await processDatasetPull(job.data.dataSourceId);
        log.info(r, "dataset pull done");
        return;
      }
      if (job.name === TRANSCRIBE_AUDIO_JOB) {
        if (!job.data.uploadedFileId) {
          throw new Error("transcribe-audio job missing uploadedFileId");
        }
        log.info({ uploadedFileId: job.data.uploadedFileId }, "transcribing audio file");
        await processAudioTranscription(job.data.uploadedFileId);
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
      connection: redisConnection().duplicate(),
      concurrency: loadConfig().FILE_INGEST_WORKER_CONCURRENCY,
    },
  );

  worker.on("ready", async () => {
    logger.info({ worker: "file-ingest" }, "ready");
    try {
      await scheduleMcpCleanup();
      await scheduleStagedCleanup();
      await schedulePushSweep();
      await scheduleOtelCleanup();
      // One remask pass per boot: a PII_MASK_KINDS change requires a restart,
      // so the sweep follows it automatically; with nothing stale it no-ops.
      // Delayed so a deploy's outgoing worker can't consume it first.
      await enqueuePiiRemask({ delayMs: PII_REMASK_BOOT_DELAY_MS });
      logger.info("mcp + staged + otel cleanup + push sweep schedulers + pii remask registered");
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

  attachWorkerHeartbeat(worker, { role: "file-ingest", queueName: FILE_INGEST_QUEUE });

  return worker;
}
