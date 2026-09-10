import type { JobsOptions, Queue } from "bullmq";

/**
 * Add a job under a fixed, entity-derived `jobId` that is meant to be re-fired
 * over the entity's lifetime — a recurring sweep tick, an operator "run again"
 * button, or a burst of writes coalesced onto one drain.
 *
 * `removeOnComplete: true` is forced here and cannot be overridden, because it
 * is the load-bearing half of the coalescing contract, not cleanup. BullMQ
 * treats `add()` with an existing `jobId` as a no-op in ANY state, including
 * `completed`, and a queue's default `removeOnComplete` is a retention window
 * (`{ count, age }`), not `true`. So a finished job lingers under its id and
 * silently swallows every later re-fire until it ages out. (This once stranded
 * a push source's documents in `pending`; see docs/architecture.md "Background
 * queues".)
 *
 * The same trap has a `failed` twin: a job that exhausted its attempts stays
 * under its id for the `removeOnFail` retention window, so an operator's
 * "run again" after fixing the cause (a bad file, a dead upstream) would be
 * swallowed too. A failed job is terminal, so it is removed here before the
 * re-add. Waiting / delayed / active jobs are left alone — coalescing onto
 * them is the point.
 *
 * Do NOT use this for a one-shot whose id is unique per occurrence
 * (`eval-<runId>`, `run-<runId>`): those never re-fire the same id, so keeping
 * the completed job for inspection is fine — call `queue.add` directly.
 */
export async function coalescedAdd<
  DataType,
  ResultType = unknown,
  NameType extends string = string,
>(
  queue: Queue<DataType, ResultType, NameType>,
  name: NameType,
  data: DataType,
  jobId: string,
  opts?: Omit<JobsOptions, "jobId" | "removeOnComplete">,
): Promise<void> {
  // BullMQ resolves `add`'s name/data params through `ExtractNameType` /
  // `ExtractDataType` conditionals that don't simplify against the free generics
  // here; cast the queue's `add` to the plain signature (calling it as a method
  // so `this` stays bound) while callers keep precise types.
  const q = queue as unknown as {
    add(n: NameType, d: DataType, o: JobsOptions): Promise<unknown>;
  };
  const existing = await queue.getJob(jobId);
  if (existing && (await existing.isFailed())) {
    await existing.remove();
  }
  await q.add(name, data, { ...opts, jobId, removeOnComplete: true });
}
