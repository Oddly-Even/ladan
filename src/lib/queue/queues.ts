/**
 * BullMQ queue definitions + helpers.
 *
 * Phase 1 has one queue, `crawl`, with two job kinds:
 *  - `run-once` — produced by `POST .../runs` (one-off, manual)
 *  - `recurring` — produced by `repeat` config on CrawlSource update interval
 *
 * Both job kinds carry the same payload `{ crawlSourceId, runId? }` and are
 * processed by the same worker handler. `runId?` is only present for
 * manual runs (the row was pre-created by the REST handler so the operator
 * can poll for status); the recurring path creates a fresh run row inside
 * the worker.
 */
import { Queue } from "bullmq";
import { redisConnection } from "./connection";

export const CRAWL_QUEUE = "crawl";

export type CrawlJobData = {
  crawlSourceId: string;
  /** Set only for manual `run-once` jobs. */
  runId?: string;
};

let cachedQueue: Queue<CrawlJobData> | null = null;

export function crawlQueue(): Queue<CrawlJobData> {
  if (cachedQueue) return cachedQueue;
  cachedQueue = new Queue<CrawlJobData>(CRAWL_QUEUE, {
    connection: redisConnection(),
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 10_000 },
      removeOnComplete: { count: 100, age: 7 * 24 * 60 * 60 }, // 100 jobs, 7d
      removeOnFail: { count: 500 },
    },
  });
  return cachedQueue;
}

export async function enqueueRunOnce(crawlSourceId: string, runId: string): Promise<void> {
  await crawlQueue().add(
    "run-once",
    { crawlSourceId, runId },
    { jobId: `run-${runId}` }, // idempotent across retries of the same REST call
  );
}

/**
 * Register or replace the repeating job for a CrawlSource using BullMQ v5's
 * job-scheduler API. The scheduler id is derived from `crawlSourceId` so
 * upsert + cancel are idempotent.
 */
export function schedulerIdFor(crawlSourceId: string): string {
  return `recurring-${crawlSourceId}`;
}

export async function scheduleRepeating(
  crawlSourceId: string,
  intervalMinutes: number,
): Promise<void> {
  await crawlQueue().upsertJobScheduler(
    schedulerIdFor(crawlSourceId),
    { every: intervalMinutes * 60_000, immediately: false },
    { name: "recurring", data: { crawlSourceId } },
  );
}

export async function cancelRepeating(crawlSourceId: string): Promise<void> {
  try {
    await crawlQueue().removeJobScheduler(schedulerIdFor(crawlSourceId));
  } catch {
    // Already absent — nothing to do.
  }
}

/**
 * Test/teardown helper. Closes the queue + its underlying redis connection.
 * Production processes lean on Bun's SIGTERM handling instead.
 */
export async function closeQueueConnections(): Promise<void> {
  if (cachedQueue) {
    await cachedQueue.close();
    cachedQueue = null;
  }
}
