/**
 * Cancel an eval run. Mirrors the crawl `cancelRun`: a queued run is dropped
 * from the queue and marked cancelled; a running run gets a Redis cancel flag
 * that `runEval` checks between questions (cooperative cancellation) and is
 * marked cancelled immediately so the UI reacts at once. The active job stops
 * at the next checkpoint rather than mid-LLM-call — the judge's own timeout
 * bounds how long that takes.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { evalRun } from "@/lib/db/schema";
import { evalQueue } from "@/lib/queue/eval-queue";
import { requestEvalCancel } from "@/lib/queue/cancel";

export type CancelEvalRunResult = "cancelled" | "not-found" | "not-cancellable";

export async function cancelEvalRun(runId: string): Promise<CancelEvalRunResult> {
  const [run] = await db.select().from(evalRun).where(eq(evalRun.id, runId)).limit(1);
  if (!run) return "not-found";
  if (run.status !== "queued" && run.status !== "running") return "not-cancellable";

  if (run.status === "queued") {
    const job = await evalQueue().getJob(`eval-${runId}`);
    if (job) await job.remove();
    await db
      .update(evalRun)
      .set({ status: "cancelled", finishedAt: new Date() })
      .where(eq(evalRun.id, runId));
    return "cancelled";
  }

  // Running: flag for the worker to stop, and mark cancelled now (the worker
  // leaves the status alone once it sees the flag).
  await requestEvalCancel(runId);
  await db
    .update(evalRun)
    .set({ status: "cancelled", finishedAt: new Date() })
    .where(and(eq(evalRun.id, runId), eq(evalRun.status, "running")));
  return "cancelled";
}
