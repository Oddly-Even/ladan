/**
 * Eval run orchestrator. Executes an `eval_run` row: for every question, for
 * every present variant (always `a`; `b` when `config_b` is set), it runs
 * retrieval through the SAME `searchKnowledge` (+ optional rerank) the live MCP
 * tool uses — but calls it DIRECTLY so it keeps the full `SearchHit[]` with
 * scores that the tool's wire formatter discards. Each (question, variant) is
 * scored with the deterministic positional metrics in `metrics.ts` and written
 * as one `eval_result` row; the run's aggregate lands on `eval_run.summary`.
 *
 * Callable from the BullMQ `eval` worker and from integration tests (inject
 * `deps.searchDeps.embedQuery` for a deterministic embedder — no Redis, no real
 * provider). Per-question failures are fail-open: a zeroed result is recorded
 * and the run continues, rather than failing the whole run on one bad query.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { evalQuestion, evalResult, evalRun, evalSet } from "@/lib/db/schema";
import {
  searchKnowledge,
  type SearchDeps,
  type SearchHit,
  type SearchKnowledgeOptions,
} from "@/lib/mcp/search-service";
import { rerankHits, type RerankDeps } from "@/lib/mcp/rerank-service";
import { tracer } from "@/lib/otel";
import { scoreArm } from "./metrics";
import type { ArmRollup, EvalConfig, EvalRunSummary, MatchGrain, ScoredArm } from "./types";

export type RunEvalDeps = {
  /** Inject a deterministic embedder in tests (bypasses provider resolution). */
  searchDeps?: SearchDeps;
  /** Inject a deterministic reranker in tests. */
  rerankDeps?: RerankDeps;
};

type Variant = "a" | "b";

const ZERO_TRACE = "0".repeat(32);

/** Map an arm's config + a question onto concrete `searchKnowledge` options. */
function configToOptions(
  config: EvalConfig,
  query: string,
  collectionId: string,
): SearchKnowledgeOptions {
  return {
    collectionIds: [collectionId],
    query,
    topK: config.topK,
    expand: config.mode === "broad",
    types: config.types ?? undefined,
    embeddingModelId: config.embeddingModelId ?? undefined,
    attribution: { collectionId, toolName: "eval" },
  };
}

/** Run one arm's retrieval, capturing a trace id and wall-clock latency. */
async function runArm(
  config: EvalConfig,
  query: string,
  collectionId: string,
  deps: RunEvalDeps,
): Promise<{ hits: SearchHit[]; traceId: string | null; latencyMs: number }> {
  const startedAt = Date.now();
  return tracer.startActiveSpan("eval.retrieve", async (span) => {
    try {
      const tid = span.spanContext().traceId;
      const traceId = tid && tid !== ZERO_TRACE ? tid : null;
      let hits = await searchKnowledge(
        configToOptions(config, query, collectionId),
        deps.searchDeps,
      );
      if (config.rerankModelId) {
        hits = await rerankHits(
          {
            rerankModelId: config.rerankModelId,
            query,
            hits,
            topN: config.topK,
            attribution: { collectionId, toolName: "eval" },
          },
          deps.rerankDeps,
        );
      }
      return { hits, traceId, latencyMs: Date.now() - startedAt };
    } finally {
      span.end();
    }
  });
}

/** Per-variant accumulator for the run rollup. */
type ArmAccumulator = { metrics: ScoredArm[]; latencies: number[]; topK: number };

function rollup(acc: ArmAccumulator): ArmRollup {
  const n = acc.metrics.length || 1;
  const meanPrecisionAtK: number[] = [];
  for (let i = 0; i < acc.topK; i++) {
    let sum = 0;
    for (const m of acc.metrics) sum += m.precisionAtK[i] ?? 0;
    meanPrecisionAtK.push(sum / n);
  }
  const mean = (pick: (m: ScoredArm) => number) => acc.metrics.reduce((s, m) => s + pick(m), 0) / n;
  return {
    meanPrecisionAtK,
    meanMrr: mean((m) => m.mrr),
    meanNdcg: mean((m) => m.ndcg),
    meanLatencyMs: acc.latencies.reduce((s, l) => s + l, 0) / n,
  };
}

export async function runEval(runId: string, deps: RunEvalDeps = {}): Promise<void> {
  const [run] = await db.select().from(evalRun).where(eq(evalRun.id, runId)).limit(1);
  if (!run) throw new Error(`eval_run ${runId} not found`);

  const [set] = await db.select().from(evalSet).where(eq(evalSet.id, run.evalSetId)).limit(1);
  if (!set) throw new Error(`eval_set ${run.evalSetId} not found`);
  const grain: MatchGrain = set.matchGrain;

  const questions = await db
    .select()
    .from(evalQuestion)
    .where(eq(evalQuestion.evalSetId, run.evalSetId))
    .orderBy(evalQuestion.createdAt, evalQuestion.id);

  await db
    .update(evalRun)
    .set({ status: "running", startedAt: new Date() })
    .where(eq(evalRun.id, runId));

  const arms: { variant: Variant; config: EvalConfig }[] = [{ variant: "a", config: run.configA }];
  if (run.configB) arms.push({ variant: "b", config: run.configB });

  const accumulators = new Map<Variant, ArmAccumulator>(
    arms.map((a) => [a.variant, { metrics: [], latencies: [], topK: a.config.topK }]),
  );

  try {
    for (const question of questions) {
      for (const { variant, config } of arms) {
        const acc = accumulators.get(variant)!;
        try {
          const { hits, traceId, latencyMs } = await runArm(
            config,
            question.query,
            run.collectionId,
            deps,
          );
          const scored = scoreArm(hits, question.expectedSourceIds, config.topK, grain);
          acc.metrics.push(scored);
          acc.latencies.push(latencyMs);
          await db.insert(evalResult).values({
            evalRunId: runId,
            evalQuestionId: question.id,
            variant,
            hits,
            hitIds: scored.hitIds,
            hitScores: scored.hitScores,
            precisionAtK: scored.precisionAtK,
            mrr: scored.mrr,
            ndcg: scored.ndcg,
            traceId,
            latencyMs,
          });
        } catch (err) {
          // Fail-open: record a zeroed result so the question still shows in the
          // table and the run completes, rather than aborting on one bad query.
          const message = err instanceof Error ? err.message : String(err);
          console.error(`[eval] run ${runId} question ${question.id} variant ${variant}:`, message);
          const zeros = new Array<number>(config.topK).fill(0);
          acc.metrics.push({ hitIds: [], hitScores: [], precisionAtK: zeros, mrr: 0, ndcg: 0 });
          acc.latencies.push(0);
          await db.insert(evalResult).values({
            evalRunId: runId,
            evalQuestionId: question.id,
            variant,
            hits: [],
            hitIds: [],
            hitScores: [],
            precisionAtK: zeros,
            mrr: 0,
            ndcg: 0,
            traceId: null,
            latencyMs: 0,
          });
        }
      }
    }

    const summary: EvalRunSummary = {
      a: rollup(accumulators.get("a")!),
      ...(accumulators.has("b") ? { b: rollup(accumulators.get("b")!) } : {}),
      questionCount: questions.length,
    };
    await db
      .update(evalRun)
      .set({ status: "completed", finishedAt: new Date(), summary })
      .where(eq(evalRun.id, runId));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(evalRun)
      .set({ status: "failed", finishedAt: new Date(), error: message.slice(0, 1000) })
      .where(eq(evalRun.id, runId));
    throw err;
  }
}
