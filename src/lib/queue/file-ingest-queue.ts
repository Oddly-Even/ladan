/**
 * BullMQ queue for asynchronous file ingestion. Lives alongside the crawl
 * queue (`./queues.ts`) but with its own queue name + worker so the two
 * pipelines don't interfere — crawl jobs and file-ingest jobs have very
 * different cost profiles (crawl spreads I/O over time; file ingest
 * burns CPU during extraction).
 */
import { Queue } from "bullmq";
import { redisConnection } from "./connection";

export const FILE_INGEST_QUEUE = "file-ingest";

/**
 * Job names dispatched on the file-ingest queue. Both share the worker
 * process for ops simplicity; the worker dispatches on `job.name` to the
 * right handler.
 */
export const FILE_INGEST_JOB = "ingest" as const;
export const CRAWL_FILE_JOB = "crawl-file" as const;
export const MCP_CLEANUP_JOB = "cleanup-mcp-expired" as const;
export const STAGED_CLEANUP_JOB = "cleanup-staged-expired" as const;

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
  await fileIngestQueue().add(
    FILE_INGEST_JOB,
    { uploadedFileId },
    { jobId: `file-${uploadedFileId}` }, // idempotent across retries
  );
}

export async function enqueueCrawlFileIngest(data: CrawlFileJobData): Promise<void> {
  const jobId = `crawl-file-${data.crawlRunId}-${encodeURIComponent(data.fileUrl)}`;
  await fileIngestQueue().add(CRAWL_FILE_JOB, { crawlFile: data }, { jobId });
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

/** Test/teardown helper. */
export async function closeFileIngestQueueConnections(): Promise<void> {
  if (cachedQueue) {
    await cachedQueue.close();
    cachedQueue = null;
  }
}
