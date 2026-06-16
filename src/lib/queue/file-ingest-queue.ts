/**
 * BullMQ queue for asynchronous file ingestion. Lives alongside the crawl
 * queue (`./queues.ts`) but with its own queue name + worker so the two
 * pipelines don't interfere — crawl jobs and file-ingest jobs have very
 * different cost profiles (crawl spreads I/O over time; file ingest
 * burns CPU during extraction).
 */
import { Queue } from "bullmq";
import { coalescedAdd } from "./coalesce";
import { redisConnection } from "./connection";

export const FILE_INGEST_QUEUE = "file-ingest";

/**
 * Job names dispatched on the file-ingest queue. Both share the worker
 * process for ops simplicity; the worker dispatches on `job.name` to the
 * right handler.
 */
export const FILE_INGEST_JOB = "ingest" as const;
/**
 * Billed speech-to-text for one already-ingested audio file (transcribe →
 * chunk → embed → ready). Enqueued by the MCP `transcribe` tool — never by
 * ingest — so the metered provider call is always an explicit, approvable
 * tool call. Rides this queue: it ends in the same chunk+embed spine.
 */
export const TRANSCRIBE_AUDIO_JOB = "transcribe-audio" as const;
export const CRAWL_FILE_JOB = "crawl-file" as const;
export const MCP_CLEANUP_JOB = "cleanup-mcp-expired" as const;
export const STAGED_CLEANUP_JOB = "cleanup-staged-expired" as const;
/**
 * Retention purge for the built-in telemetry store (`otel_span` / `otel_log`
 * rows older than OTEL_RETENTION_DAYS). Rides this queue like the other
 * cleanup passes — it's a single bounded DELETE, not worth a worker.
 */
export const OTEL_CLEANUP_JOB = "cleanup-otel-expired" as const;
/**
 * Drain one push source's `pending` documents (chunk + embed + write chunks +
 * flip `ready`). Carries `{ dataSourceId }`. Rides this queue rather than a
 * dedicated worker: the file-ingest worker already owns the
 * extract→chunk→embed→persist→reconcile spine, and binary push files already
 * land here, so text push joins them instead of growing the worker count.
 */
export const PUSH_DRAIN_JOB = "push-drain" as const;
/**
 * Recurring safety net: re-enqueue any push source that still has `pending`
 * docs. Closes the gap where a push lands while a source's drain job is
 * *active* (BullMQ rejects the duplicate coalescing jobId), which would
 * otherwise strand the new rows until the next push.
 */
export const PUSH_SWEEP_JOB = "push-sweep" as const;
/**
 * Retroactive PII remask sweep (`remaskDocuments`): reapply the current
 * `PII_MASK_KINDS` to rows masked under an older config. Enqueued at every
 * worker boot (a config change requires a restart) and on demand from the
 * operator UI / management MCP. No-ops when nothing is stale.
 */
export const PII_REMASK_JOB = "pii-remask" as const;
/**
 * PII scan backfill (`backfillPiiCounts`): fill `pii_counts` / `pii_matches`
 * for rows whose `pii_matches` is still NULL (written before the ingest scan
 * or the matches register existed). On-demand only — new writes scan inline
 * at upsert, so there is nothing for a recurring pass to find.
 */
export const PII_BACKFILL_JOB = "pii-backfill" as const;
/**
 * Pull one dataset source's external open-data API into collection-owned
 * tabular files (`src/lib/data-sources/process-dataset-pull.ts`). Carries
 * `{ dataSourceId }`. Rides this queue: the produced CSVs flow through the
 * same `performUpload` → tabular-ingest spine binary push files use, so no
 * new worker.
 */
export const DATASET_PULL_JOB = "dataset-pull" as const;

export type CrawlFileJobData = {
  fileUrl: string;
  mimeType: string;
  anchorText: string;
  crawlSourceId: string;
  crawlRunId: string;
  embeddingModelId: string;
  collectionId: string;
  dataSourceId: string;
  /** `embedding_model.seq` — Tier-1 cache partition key. */
  modelKey: number;
  providerCredentialId: string;
  providerKind: string;
  modelName: string;
  dim: number;
  chunkSize: number;
  chunkOverlap: number;
  passagePrefix: string;
  linkedFromUrl: string;
  linkedFromTitle: string | null;
};

export type FileIngestJobData = {
  /** Present for `ingest` jobs; absent for cleanup. */
  uploadedFileId?: string;
  /** Present for `crawl-file` jobs. */
  crawlFile?: CrawlFileJobData;
  /** Present for `push-drain` and `dataset-pull` jobs. */
  dataSourceId?: string;
};

let cachedQueue: Queue<FileIngestJobData> | null = null;

export function fileIngestQueue(): Queue<FileIngestJobData> {
  if (cachedQueue) return cachedQueue;
  cachedQueue = new Queue<FileIngestJobData>(FILE_INGEST_QUEUE, {
    connection: redisConnection(),
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 15_000 },
      removeOnComplete: { count: 200, age: 7 * 24 * 60 * 60 },
      removeOnFail: { count: 500 },
    },
  });
  return cachedQueue;
}

export async function enqueueFileIngest(uploadedFileId: string): Promise<void> {
  // Fixed jobId: idempotent across retries. The same id is also re-fired by the
  // operator "re-ingest" path (`reingestFileCommand`) after the first ingest has
  // completed, so this routes through `coalescedAdd` to force
  // `removeOnComplete: true` — otherwise the lingering completed job (the queue
  // default retains 200) silently swallows the re-ingest and it no-ops.
  await coalescedAdd(
    fileIngestQueue(),
    FILE_INGEST_JOB,
    { uploadedFileId },
    `file-${uploadedFileId}`,
  );
}

export async function enqueueAudioTranscription(uploadedFileId: string): Promise<void> {
  await fileIngestQueue().add(
    TRANSCRIBE_AUDIO_JOB,
    { uploadedFileId },
    {
      // No fixed jobId: a failed job would block a same-id re-add, and the
      // atomic status claim (`claimAudioTranscription`) already guarantees at
      // most one start per file. One attempt: the provider call is billed per
      // minute, so BullMQ must never silently re-transcribe. A failure
      // surfaces via transcription_status; calling transcribe again retries
      // explicitly.
      attempts: 1,
    },
  );
}

export async function enqueueCrawlFileIngest(data: CrawlFileJobData): Promise<void> {
  const jobId = `crawl-file-${data.crawlRunId}-${encodeURIComponent(data.fileUrl)}`;
  await fileIngestQueue().add(CRAWL_FILE_JOB, { crawlFile: data }, { jobId });
}

/**
 * Enqueue a drain job for one push source. The `jobId` coalesces a burst of
 * pushes to one source onto a single queued job — the drain query claims ALL
 * the source's `pending` rows regardless of how many push calls fired, keeping
 * 100k single-doc pushes at O(active sources) jobs, not O(docs).
 * `removeOnComplete` means the jobId only coalesces an in-flight burst, never
 * silently swallows a later enqueue once the job has drained and been removed.
 */
export async function enqueuePushDrain(dataSourceId: string): Promise<void> {
  await fileIngestQueue().add(
    PUSH_DRAIN_JOB,
    { dataSourceId },
    // `removeOnComplete: true` is load-bearing, not cleanup: the coalescing
    // jobId only frees a later enqueue once the finished job is gone. Inheriting
    // the queue default (`count: 200`) leaves the completed job in Redis, so the
    // recurring sweep's re-enqueue is silently swallowed and pending docs strand
    // for up to the retention window. Mirrors `enqueueDatasetPull`.
    { jobId: `push-drain-${dataSourceId}`, removeOnComplete: true },
  );
}

/**
 * Enqueue one pull for a dataset source. Same coalescing shape as
 * `enqueuePushDrain`: the fixed `jobId` collapses a sweep tick + a manual
 * "pull now" into one queued job, and `removeOnComplete: true` keeps the next
 * trigger unblocked. One attempt — the pull handler bumps `next_refresh_at`
 * on failure too, so the sweep retries on its own cadence instead of BullMQ
 * hammering a broken upstream API.
 */
export async function enqueueDatasetPull(dataSourceId: string): Promise<void> {
  await fileIngestQueue().add(
    DATASET_PULL_JOB,
    { dataSourceId },
    {
      jobId: `dataset-pull-${dataSourceId}`,
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: { count: 50 },
    },
  );
}

/**
 * Enqueue one PII remask pass. The fixed `jobId` coalesces concurrent
 * triggers (worker boot + operator button); `removeOnComplete: true` means a
 * finished pass never blocks the next trigger. One attempt — the pass is
 * idempotent and re-runs at the next boot or button press anyway.
 *
 * `delayMs` matters for the boot trigger: during a zero-downtime deploy the
 * OUTGOING worker still consumes this queue while the new one boots, so an
 * immediate enqueue gets processed by the old container under the old config
 * (or, on the deploy that introduces a job kind, skipped as unknown). The
 * delay holds the job until the old container has drained.
 */
export async function enqueuePiiRemask(opts: { delayMs?: number } = {}): Promise<void> {
  await fileIngestQueue().add(
    PII_REMASK_JOB,
    {},
    {
      jobId: "pii-remask",
      attempts: 1,
      delay: opts.delayMs ?? 0,
      removeOnComplete: true,
      removeOnFail: { count: 10 },
    },
  );
}

/** Boot-trigger grace: outlives kamal's old-container drain window. */
export const PII_REMASK_BOOT_DELAY_MS = 90_000;

/**
 * Enqueue one PII backfill pass. Same shape as `enqueuePiiRemask`: the fixed
 * `jobId` coalesces concurrent triggers, `removeOnComplete: true` keeps the
 * next trigger unblocked, and one attempt — the pass is idempotent, so a
 * failure is retried by pressing the button again, not by BullMQ.
 */
export async function enqueuePiiBackfill(): Promise<void> {
  await fileIngestQueue().add(
    PII_BACKFILL_JOB,
    {},
    {
      jobId: "pii-backfill",
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: { count: 10 },
    },
  );
}

/**
 * Register the recurring push-pending sweep scheduler. Idempotent — safe to
 * call on every worker boot; BullMQ keeps the latest cadence.
 */
export async function schedulePushSweep(everyMs: number = 30_000): Promise<void> {
  await fileIngestQueue().upsertJobScheduler(
    "push-sweep",
    { every: everyMs },
    {
      name: PUSH_SWEEP_JOB,
      data: {},
      opts: { attempts: 1, removeOnComplete: true, removeOnFail: { count: 100 } },
    },
  );
}

/**
 * Register the recurring MCP-cleanup job scheduler. Idempotent — calling on
 * every worker boot is safe; BullMQ keeps the latest cadence.
 */
export async function scheduleMcpCleanup(everyMs: number = 15 * 60_000): Promise<void> {
  await fileIngestQueue().upsertJobScheduler(
    "mcp-cleanup",
    { every: everyMs },
    {
      name: MCP_CLEANUP_JOB,
      data: {},
      opts: { attempts: 1, removeOnComplete: true, removeOnFail: { count: 100 } },
    },
  );
}

/**
 * Recurring staging-tier TTL purge. Same shape as `scheduleMcpCleanup`,
 * separate job key so BullMQ tracks them independently.
 */
export async function scheduleStagedCleanup(everyMs: number = 15 * 60_000): Promise<void> {
  await fileIngestQueue().upsertJobScheduler(
    "staged-cleanup",
    { every: everyMs },
    {
      name: STAGED_CLEANUP_JOB,
      data: {},
      opts: { attempts: 1, removeOnComplete: true, removeOnFail: { count: 100 } },
    },
  );
}

/**
 * Recurring telemetry-store retention purge. Hourly: the retention window is
 * measured in days, so finer cadence buys nothing.
 */
export async function scheduleOtelCleanup(everyMs: number = 60 * 60_000): Promise<void> {
  await fileIngestQueue().upsertJobScheduler(
    "otel-cleanup",
    { every: everyMs },
    {
      name: OTEL_CLEANUP_JOB,
      data: {},
      opts: { attempts: 1, removeOnComplete: true, removeOnFail: { count: 100 } },
    },
  );
}

/** Test/teardown helper. */
export async function closeFileIngestQueueConnections(): Promise<void> {
  if (cachedQueue) {
    await cachedQueue.close();
    cachedQueue = null;
  }
}
