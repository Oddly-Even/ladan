/**
 * Eval-run orphan recovery — restart resilience. If the eval worker dies (or is
 * redeployed) mid-run, the `eval_run` row is left stuck `queued`/`running` and
 * the `eval_run_one_active_per_set` index then blocks any new run for that set.
 *
 * Unlike the crawl sweep's time-ceiling heuristic, this checks the source of
 * truth: is a live BullMQ job still backing the run? A run with no live job
 * (its job completed/failed/stalled, or never existed) is an orphan and is
 * marked `failed`. Runs whose job is still waiting/active/delayed are left
 * alone. Called from the deployment `refresh-sweep` tick (every minute, on the
 * always-up crawl worker), so recovery happens without operator action.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { evalRun } from "@/lib/db/schema";
import { evalQueue } from "@/lib/queue/eval-queue";
import { clearEvalCancelKey } from "@/lib/queue/cancel";
import { recordAudit } from "@/lib/audit/recorder";

/** BullMQ states that mean a job is still on its way to (re)running. */
const ALIVE_STATES = new Set(["waiting", "waiting-children", "active", "delayed", "prioritized"]);

export async function recoverOrphanedEvalRuns(): Promise<number> {
  const active = await db
    .select({ id: evalRun.id, evalSetId: evalRun.evalSetId })
    .from(evalRun)
    .where(inArray(evalRun.status, ["queued", "running"]));
  if (active.length === 0) return 0;

  let recovered = 0;
  for (const run of active) {
    const job = await evalQueue().getJob(`eval-${run.id}`);
    const state = job ? await job.getState() : null;
    if (state && ALIVE_STATES.has(state)) continue; // a worker still has it (or will)

    const [updated] = await db
      .update(evalRun)
      .set({
        status: "failed",
        finishedAt: new Date(),
        error: "Orphaned: the eval worker stopped before the run finished",
      })
      .where(and(eq(evalRun.id, run.id), inArray(evalRun.status, ["queued", "running"])))
      .returning({ id: evalRun.id });
    if (!updated) continue;

    await clearEvalCancelKey(run.id).catch(() => {});
    await recordAudit({
      action: "admin.eval_run.orphan-recovered",
      actorKind: "worker",
      actorRef: "refresh-sweep",
      targetType: "eval_run",
      targetId: run.id,
      params: { evalSetId: run.evalSetId },
      result: "ok",
    });
    recovered += 1;
  }
  return recovered;
}
