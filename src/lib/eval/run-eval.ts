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
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { evalQuestion, evalResult, evalRun, evalSet } from "@/lib/db/schema";
import { clearEvalCancelKey, isEvalCancelRequested } from "@/lib/queue/cancel";
import {
  searchKnowledge,
  type SearchDeps,
  type SearchHit,
  type SearchKnowledgeOptions,
} from "@/lib/mcp/search-service";
import { rerankHits, type RerankDeps } from "@/lib/mcp/rerank-service";
import { tracer } from "@/lib/otel";
import { logger } from "@/lib/logger";
import type { LanguageModelV3 } from "@ai-sdk/provider";
import { scoreArm } from "./metrics";
import { createEvalJudge, type EvalJudge } from "./judge";
import type { ArmRollup, EvalConfig, EvalRunSummary, MatchGrain, ScoredArm } from "./types";

export type RunEvalDeps = {
  /** Inject a deterministic embedder in tests (bypasses provider resolution). */
  searchDeps?: SearchDeps;
  /** Inject a deterministic reranker in tests. */
  rerankDeps?: RerankDeps;
  /** Inject a deterministic judge in tests (bypasses the completion model). */
  judge?: EvalJudge;
  /** Seam for the production judge to use a fake chat model in tests. */
  buildChatModel?: (
    providerCredentialId: string,
    modelName: string,
  ) => Promise<LanguageModelV3> | LanguageModelV3;
};

type Variant = "a" | "b";

const ZERO_TRACE = "0".repeat(32);

/** Map an arm's config + a question onto concrete `searchKnowledge` options. */
function configToOptions(
  config: EvalConfig,
  query: string,
  collectionId: string,
  runId: string,
): SearchKnowledgeOptions {
  return {
    collectionIds: [collectionId],
    query,
    topK: config.topK,
    expand: config.mode === "broad",
    types: config.types ?? undefined,
    embeddingModelId: config.embeddingModelId ?? undefined,
    attribution: { collectionId, toolName: "eval", evalRunId: runId },
  };
}

/**
 * Run one arm's retrieval, capturing a trace id and split timings so the worker
 * log can show where the time goes (embed+kNN vs rerank).
 */
async function runArm(
  config: EvalConfig,
  query: string,
  collectionId: string,
  runId: string,
  deps: RunEvalDeps,
): Promise<{ hits: SearchHit[]; traceId: string | null; latencyMs: number; rerankMs: number }> {
  const startedAt = Date.now();
  return tracer.startActiveSpan("eval.retrieve", async (span) => {
    try {
      const tid = span.spanContext().traceId;
      const traceId = tid && tid !== ZERO_TRACE ? tid : null;
      let hits = await searchKnowledge(
        configToOptions(config, query, collectionId, runId),
        deps.searchDeps,
      );
      let rerankMs = 0;
      if (config.rerankModelId) {
        const rerankStart = Date.now();
        hits = await rerankHits(
          {
            rerankModelId: config.rerankModelId,
            query,
            hits,
            topN: config.topK,
            attribution: { collectionId, toolName: "eval", evalRunId: runId },
          },
          deps.rerankDeps,
        );
        rerankMs = Date.now() - rerankStart;
      }
      return { hits, traceId, latencyMs: Date.now() - startedAt, rerankMs };
    } finally {
      span.end();
    }
  });
}

/** Per-variant accumulator for the run rollup. */
type ArmAccumulator = {
  metrics: ScoredArm[];
  latencies: number[];
  judgeScores: number[];
  topK: number;
};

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
    // Averaged over the questions the judge actually scored (a judge failure
    // skips that question rather than counting as zero). Omitted when no judge.
    ...(acc.judgeScores.length > 0
      ? { meanJudgeScore: acc.judgeScores.reduce((s, v) => s + v, 0) / acc.judgeScores.length }
      : {}),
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

  const arms: { variant: Variant; config: EvalConfig }[] = [{ variant: "a", config: run.configA }];
  if (run.configB) arms.push({ variant: "b", config: run.configB });

  const accumulators = new Map<Variant, ArmAccumulator>(
    arms.map((a) => [
      a.variant,
      { metrics: [], latencies: [], judgeScores: [], topK: a.config.topK },
    ]),
  );

  await db
    .update(evalRun)
    .set({ status: "running", startedAt: new Date() })
    .where(eq(evalRun.id, runId));

  const log = logger.child({ component: "eval", runId });
  const runStartedAt = Date.now();
  let cancelled = false;
  let judgeFailures = 0;
  try {
    // Opt-in LLM judge, resolved once. Inside the try so a model/credential
    // failure marks the run `failed` instead of leaving it stuck `running`.
    const judge: EvalJudge | null = run.judgeCompletionModelId
      ? (deps.judge ??
        (await createEvalJudge(
          run.judgeCompletionModelId,
          { collectionId: run.collectionId, toolName: "eval", evalRunId: runId },
          deps.buildChatModel,
        )))
      : null;
    log.info(
      { questions: questions.length, arms: arms.length, judge: judge != null },
      "eval run started",
    );

    for (const question of questions) {
      // Cooperative cancellation: a cancel request stops the run at the next
      // question boundary (the judge's own timeout bounds the current one).
      if (await isEvalCancelRequested(runId)) {
        cancelled = true;
        break;
      }
      for (const { variant, config } of arms) {
        const acc = accumulators.get(variant)!;
        try {
          const { hits, traceId, latencyMs, rerankMs } = await runArm(
            config,
            question.query,
            run.collectionId,
            runId,
            deps,
          );
          const scored = scoreArm(hits, question.expectedSourceIds, config.topK, grain);
          acc.metrics.push(scored);
          acc.latencies.push(latencyMs);

          // Judge in its own try/catch so a grading failure never discards the
          // deterministic retrieval metrics we already computed.
          let judgeScore: number | null = null;
          let judgeReasoning: string | null = null;
          let judgeMs = 0;
          if (judge) {
            const judgeStart = Date.now();
            try {
              const verdict = await judge.scoreFaithfulness(
                question.query,
                hits,
                question.expectedSources,
              );
              judgeMs = Date.now() - judgeStart;
              judgeScore = verdict.score;
              judgeReasoning = verdict.reasoning;
              acc.judgeScores.push(verdict.score);
            } catch (judgeErr) {
              judgeMs = Date.now() - judgeStart;
              judgeFailures += 1;
              const m = judgeErr instanceof Error ? judgeErr.message : String(judgeErr);
              log.warn({ questionId: question.id, variant, judgeMs, err: m }, "eval judge failed");
              // Surface the failure in the results table (score stays null, so it
              // doesn't skew the mean). A null score + a reasoning is the UI's
              // signal to render this as an error, not a grade.
              judgeReasoning = /timed out|timeout|aborted/i.test(m)
                ? "Judge timed out"
                : `Judge unavailable: ${m.slice(0, 160)}`;
            }
          }

          // Per-(question, variant) timings — the worker log to spot the
          // bottleneck: retrieval (embed+kNN) vs rerank vs judge.
          log.info(
            {
              questionId: question.id,
              variant,
              hits: hits.length,
              retrieveMs: latencyMs - rerankMs,
              rerankMs,
              judgeMs,
              judgeScore,
            },
            "eval result",
          );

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
            judgeScore,
            judgeReasoning,
            traceId,
            latencyMs,
          });
        } catch (err) {
          // Fail-open: record a zeroed result so the question still shows in the
          // table and the run completes, rather than aborting on one bad query.
          const message = err instanceof Error ? err.message : String(err);
          log.warn({ questionId: question.id, variant, err: message }, "eval question failed");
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

    if (cancelled) {
      // `cancelEvalRun` already flipped the row, but set it here too (guarded)
      // so a cancel that only set the flag still ends the run cleanly.
      await db
        .update(evalRun)
        .set({ status: "cancelled", finishedAt: new Date() })
        .where(and(eq(evalRun.id, runId), eq(evalRun.status, "running")));
      log.info({ totalMs: Date.now() - runStartedAt }, "eval run cancelled");
      return;
    }

    const summary: EvalRunSummary = {
      a: rollup(accumulators.get("a")!),
      ...(accumulators.has("b") ? { b: rollup(accumulators.get("b")!) } : {}),
      questionCount: questions.length,
      ...(judgeFailures > 0 ? { judgeFailures } : {}),
    };
    await db
      .update(evalRun)
      .set({ status: "completed", finishedAt: new Date(), summary })
      .where(eq(evalRun.id, runId));
    log.info({ totalMs: Date.now() - runStartedAt }, "eval run completed");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error({ totalMs: Date.now() - runStartedAt, err: message }, "eval run failed");
    await db
      .update(evalRun)
      .set({ status: "failed", finishedAt: new Date(), error: message.slice(0, 1000) })
      .where(eq(evalRun.id, runId));
    throw err;
  } finally {
    // Best-effort: drop the cancel flag so a later run for the same set isn't
    // pre-cancelled by a stale key (the key also TTLs out on its own).
    await clearEvalCancelKey(runId).catch(() => {});
  }
}
