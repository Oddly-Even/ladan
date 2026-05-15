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

export type FileIngestJobData = {
  uploadedFileId: string;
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
    "ingest",
    { uploadedFileId },
    { jobId: `file-${uploadedFileId}` }, // idempotent across retries
  );
}

/** Test/teardown helper. */
export async function closeFileIngestQueueConnections(): Promise<void> {
  if (cachedQueue) {
    await cachedQueue.close();
    cachedQueue = null;
  }
}
