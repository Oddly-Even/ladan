/**
 * Synchronous request/reply over a BullMQ queue.
 *
 * The rest of the queue layer is fire-and-forget (status tracked in DB rows).
 * The `exec` queue is the one exception: a tool call must block on the job's
 * result and return it inline. BullMQ supports this via `QueueEvents` +
 * `Job.waitUntilFinished` — we enqueue, then await the `completed`/`failed`
 * event for that job id (carried on the QueueEvents stream, independent of job
 * retention, so `removeOnComplete` is safe).
 *
 * A failed job rejects with an `Error` whose message is the worker's
 * `failedReason` (the thrown error's message). The job's concrete error *class*
 * is lost across the boundary, but the message survives — callers that only need
 * the message (e.g. surfacing a DuckDB rejection to the LLM verbatim) are
 * unaffected. `ttlMs` caps the wait so a dead/saturated worker can't hang the
 * caller forever.
 */
import type { Queue, QueueEvents } from "bullmq";

export async function runJobAndWait<TData, TResult>(
  queue: Queue<TData>,
  events: QueueEvents,
  jobName: string,
  data: TData,
  opts: { ttlMs: number },
): Promise<TResult> {
  // BullMQ's add() name/data/result generics (Extract*Type) don't simplify for a
  // free TData type param; this is a thin RPC wrapper, so we drop to the default
  // generics for the add() call and assert the result at the boundary.
  const job = await (queue as Queue).add(jobName, data);
  return (await job.waitUntilFinished(events, opts.ttlMs)) as TResult;
}
