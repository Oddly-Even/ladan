/**
 * BullMQ queue for Tier-2 derived-table reconciliation. One job = one
 * `(collection, type, model, dim)` tuple, which is exactly the identity of a
 * single derived search table. Jobs are coalesced by `jobId` with a short
 * delay so a burst of write events (a crawl run touching many pages) collapses
 * onto one reconcile per tuple instead of thrashing the HNSW index.
 */
import { Queue } from "bullmq";
import type { PageType } from "@/lib/db/chunk-embedding-tables";
import { redisConnection } from "./connection";

export const RECONCILE_QUEUE = "reconcile";
export const RECONCILE_TUPLE_JOB = "reconcile-tuple" as const;
/** Repeatable Tier-1 orphan purge. Rides the reconcile worker (see start/reconcile.ts). */
export const EMBEDDING_CACHE_PURGE_JOB = "embedding-cache-purge" as const;
const EMBEDDING_CACHE_PURGE_SCHEDULER_ID = "embedding-cache-purge";
const EMBEDDING_CACHE_PURGE_INTERVAL_MS = 24 * 60 * 60_000; // daily

export type ReconcileTupleJobData = {
  collectionId: string;
  type: PageType;
  modelKey: number;
  dim: number;
};

/** Default coalescing delay — absorbs a burst of enqueue calls into one run. */
const DEFAULT_DELAY_MS = 3_000;

let cachedQueue: Queue<ReconcileTupleJobData> | null = null;

export function reconcileQueue(): Queue<ReconcileTupleJobData> {
  if (cachedQueue) return cachedQueue;
  cachedQueue = new Queue<ReconcileTupleJobData>(RECONCILE_QUEUE, {
    connection: redisConnection(),
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 15_000 },
      // Remove on completion so the per-tuple `jobId` only coalesces a burst
      // (jobs still pending/active/delayed), NOT every future enqueue: BullMQ
      // ignores `add()` for a jobId that still exists as a retained completed
      // job, which would silently no-op a manual re-sync or a later re-crawl.
      removeOnComplete: true,
      removeOnFail: { count: 500 },
    },
  });
  return cachedQueue;
}

export async function enqueueReconcileTuple(
  data: ReconcileTupleJobData,
  opts: { delayMs?: number } = {},
): Promise<void> {
  const jobId = `recon-${data.collectionId}-${data.type}-${data.modelKey}-${data.dim}`;
  await reconcileQueue().add(RECONCILE_TUPLE_JOB, data, {
    jobId,
    delay: opts.delayMs ?? DEFAULT_DELAY_MS,
  });
}

/**
 * Register (or upsert) the daily embedding-cache purge scheduler. Idempotent —
 * safe to call on every reconcile-worker startup. Data carries a dummy tuple to
 * satisfy the queue's payload type (the worker dispatches on job name, see
 * start/reconcile.ts).
 */
export async function registerEmbeddingCachePurgeSchedule(): Promise<void> {
  await reconcileQueue().upsertJobScheduler(
    EMBEDDING_CACHE_PURGE_SCHEDULER_ID,
    { every: EMBEDDING_CACHE_PURGE_INTERVAL_MS, immediately: false },
    {
      name: EMBEDDING_CACHE_PURGE_JOB,
      data: { collectionId: "", type: "web_page", modelKey: 0, dim: 0 },
    },
  );
}

/** Test/teardown helper. */
export async function closeReconcileQueueConnections(): Promise<void> {
  if (cachedQueue) {
    await cachedQueue.close();
    cachedQueue = null;
  }
}
