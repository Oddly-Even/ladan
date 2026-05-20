/**
 * BullMQ queue definitions + helpers.
 *
 * One queue, `crawl`, with two job kinds:
 *  - `run-once` — produced by `POST .../runs` (manual) AND by the
 *    deployment-wide refresh sweep when a source's `next_refresh_at`
 *    is overdue. Always carries a pre-created `runId`.
 *  - `sweep`    — the recurring scheduler tick. The handler scans for
 *    overdue sources and enqueues `run-once` jobs.
 *
 * Per-source `recurring` jobs were retired alongside `updateIntervalMinutes`.
 * Cadence is now deployment-wide (24h floor + SWR-style refresh on access).
 */
import { Queue } from "bullmq";
import { redisConnection } from "./connection";

export const CRAWL_QUEUE = "crawl";

export type CrawlJobData = {
  crawlSourceId: string;
  /** Set only for `run-once` jobs. `sweep` ticks ignore it. */
  runId?: string;
  /**
   * Skip conditional-GET cache hints (If-None-Match / If-Modified-Since)
   * and re-download every page. Operators set this for "I just published
   * to this URL but my CDN is still 304ing" debugging flows.
   */
  force?: boolean;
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

export async function enqueueRunOnce(
  crawlSourceId: string,
  runId: string,
  opts: { force?: boolean } = {},
): Promise<void> {
  await crawlQueue().add(
    "run-once",
    { crawlSourceId, runId, force: opts.force },
    { jobId: `run-${runId}` }, // idempotent across retries of the same REST call
  );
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
