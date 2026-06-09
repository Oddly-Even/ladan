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
import { redisConnection } from "./connection";

export const EVAL_QUEUE = "eval";
export const EVAL_RUN_JOB = "eval-run" as const;
/** Repeatable knowledge-gap mining job. Rides the eval worker (see start/eval.ts). */
export const GAP_MINE_JOB = "gap-mine" as const;
const GAP_MINE_SCHEDULER_ID = "gap-mine";
const GAP_MINE_INTERVAL_MS = 24 * 60 * 60_000; // daily

export type EvalRunJobData = { runId: string };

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

/** Test/teardown helper. */
export async function closeEvalQueueConnections(): Promise<void> {
  if (cachedQueue) {
    await cachedQueue.close();
    cachedQueue = null;
  }
}
