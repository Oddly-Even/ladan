/**
 * BullMQ queue for eval runs. One job = one `eval_run` row to execute. A server
 * action writes the `queued` row and enqueues; the `eval` worker calls
 * `runEval(runId)`, which walks every question × variant and writes results.
 *
 * Jobs are keyed by `eval-${runId}` so a double-submit of the same run coalesces
 * onto one job (the DB's partial-unique `eval_run_one_active_per_set` index is
 * the harder guard — only one active run per set exists to enqueue at all).
 */
import { Queue } from "bullmq";
import type { BriefEnrichJobData } from "@/lib/brief/generate";
import { redisConnection } from "./connection";

export const EVAL_QUEUE = "eval";
export const EVAL_RUN_JOB = "eval-run" as const;
/** Morgonbrief headline generation, enqueued on a cache miss at page render. */
export const BRIEF_ENRICH_JOB = "brief-enrich" as const;
/** Repeatable knowledge-gap mining job. Rides the eval worker (see start/eval.ts). */
export const GAP_MINE_JOB = "gap-mine" as const;
const GAP_MINE_SCHEDULER_ID = "gap-mine";
const GAP_MINE_INTERVAL_MS = 24 * 60 * 60_000; // daily
/** Space-topic mining: a daily full pass + debounced per-collection re-mines. */
export const TOPIC_MINE_JOB = "topic-mine" as const;
const TOPIC_MINE_SCHEDULER_ID = "topic-mine";
const TOPIC_MINE_INTERVAL_MS = 24 * 60 * 60_000; // daily
const TOPIC_MINE_DEBOUNCE_MS = 10 * 60_000;

export type EvalRunJobData = { runId: string; collectionId?: string; brief?: BriefEnrichJobData };

let cachedQueue: Queue<EvalRunJobData> | null = null;

export function evalQueue(): Queue<EvalRunJobData> {
  if (cachedQueue) return cachedQueue;
  cachedQueue = new Queue<EvalRunJobData>(EVAL_QUEUE, {
    connection: redisConnection(),
    defaultJobOptions: {
      // A run is long and writes incrementally; a blind retry would double-write
      // results (the per-(run,question,variant) unique index would then throw).
      // One attempt — a failed run is marked `failed` and re-run explicitly.
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: { count: 500 },
    },
  });
  return cachedQueue;
}

export async function enqueueEvalRun(runId: string): Promise<void> {
  await evalQueue().add(EVAL_RUN_JOB, { runId }, { jobId: `eval-${runId}` });
}

/**
 * Register (or upsert) the daily gap-mine scheduler. Idempotent — safe to call
 * on every eval-worker startup. Data carries the dummy `runId: ""` to satisfy
 * the queue's payload type (the worker dispatches on job name, see start/eval.ts).
 */
export async function registerGapMineSchedule(): Promise<void> {
  await evalQueue().upsertJobScheduler(
    GAP_MINE_SCHEDULER_ID,
    { every: GAP_MINE_INTERVAL_MS, immediately: false },
    { name: GAP_MINE_JOB, data: { runId: "" } },
  );
}

/** Register (or upsert) the daily topic-mine scheduler. Idempotent. */
export async function registerTopicMineSchedule(): Promise<void> {
  await evalQueue().upsertJobScheduler(
    TOPIC_MINE_SCHEDULER_ID,
    { every: TOPIC_MINE_INTERVAL_MS, immediately: false },
    { name: TOPIC_MINE_JOB, data: { runId: "" } },
  );
}

/**
 * Debounced per-collection topic re-mine, enqueued from the reconcile fan-out
 * so topics follow content changes without waiting for the daily pass. The
 * fixed jobId coalesces a burst of changes onto one delayed job (debounce-first:
 * later changes during the delay ride the same job; the mine's signature gate
 * makes a premature run a cheap no-op followed by the daily catch-up).
 */
export async function enqueueTopicMine(collectionId: string): Promise<void> {
  await evalQueue().add(
    TOPIC_MINE_JOB,
    { runId: "", collectionId },
    {
      jobId: `topic-mine-${collectionId}`,
      delay: TOPIC_MINE_DEBOUNCE_MS,
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: { count: 50 },
    },
  );
}

/**
 * Enqueue Morgonbriefen's headline generation for one (day, locale, facts
 * signature). The jobId folds in the signature prefix so a burst of visits on
 * the same facts coalesces onto one job; changed facts mint a new id.
 */
export async function enqueueBriefEnrich(data: BriefEnrichJobData): Promise<void> {
  await evalQueue().add(
    BRIEF_ENRICH_JOB,
    { runId: "", brief: data },
    {
      jobId: `brief-${data.day}-${data.locale}-${data.signature.slice(0, 12)}`,
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: { count: 50 },
    },
  );
}

/** Test/teardown helper. */
export async function closeEvalQueueConnections(): Promise<void> {
  if (cachedQueue) {
    await cachedQueue.close();
    cachedQueue = null;
  }
}
