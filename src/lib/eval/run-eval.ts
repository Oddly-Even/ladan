/**
 * Eval run orchestrator. Executes an `eval_run` row: it resolves each arm
 * (always `a`; `b` when present) to the exact tool config a live consumer would
 * get (`resolveArm`), then for every question drives that arm's tool through the
 * SAME executor the live MCP tool uses — `searchKnowledge` / `runDeepRetrieve`
 * (ranked hits) or `runOverview` / `runDeepResearch` (prose + citations).
 *
 * The metric family follows the tool: retrieval tools score positionally
 * (P@k / MRR / nDCG + optional faithfulness judge); synthesis tools score
 * citation grounding (precision/recall by URL) + an optional answer-quality
 * judge; `assistant_chat` arms put a host LLM in the loop (`assistant-chat.ts`)
 * and score tool selection (toolflow) + the same answer family on the final
 * text. Each (question, variant) is written as one `eval_result` row; the run's
 * aggregate lands on `eval_run.summary`.
 *
 * Callable from the BullMQ `eval` worker and from integration tests (inject
 * `deps.searchDeps.embedQuery` for a deterministic embedder, `deps.chatDeps` /
 * `deps.judge` / `deps.answerJudge` for deterministic LLM steps). Per-question
 * failures are fail-open: a zeroed result is recorded and the run continues.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { evalQuestion, evalResult, evalRun, evalSet } from "@/lib/db/schema";
import { clearEvalCancelKey, isEvalCancelRequested } from "@/lib/queue/cancel";
import { OrphanedJobError } from "@/lib/queue/orphaned-job";
import { searchKnowledge, type SearchDeps, type SearchHit } from "@/lib/mcp/search-service";
import { rerankHits, type RerankDeps } from "@/lib/mcp/rerank-service";
import { runDeepRetrieve } from "@/lib/llm/graphs/deep-retrieve";
import { runOverview } from "@/lib/llm/graphs/overview";
import { runDeepResearch } from "@/lib/llm/graphs/deep-research";
import { tracer } from "@/lib/otel";
import { logger } from "@/lib/logger";
import type { LanguageModelV3 } from "@ai-sdk/provider";
import { loadConfig } from "@/lib/config";
import { resolveStoredRecipes } from "@/lib/recipes/resolve";
import { loadRecipeOverrides } from "@/lib/recipes/store";
import { substituteVars } from "@/lib/recipes/args";
import { citationMetrics, scoreArm } from "./metrics";
import { createEvalJudge, type EvalJudge } from "./judge";
import { createAnswerJudge, type AnswerJudge } from "./answer-judge";
import { resolveArm } from "./resolve-arm";
import { runAssistantChat } from "./assistant-chat";
import { computeToolflowScore } from "./tool-categories";
import type {
  AnyResolvedArm,
  ArmRollup,
  EvalArm,
  EvalCitation,
  EvalRunSummary,
  MatchGrain,
  MetricKind,
  ResolvedArm,
  ScoredArm,
  ToolflowScore,
} from "./types";

type BuildChatModel = (
  providerCredentialId: string,
  modelName: string,
) => Promise<LanguageModelV3> | LanguageModelV3;

export type RunEvalDeps = {
  /** Inject a deterministic embedder in tests (bypasses provider resolution). */
  searchDeps?: SearchDeps;
  /** Inject a deterministic reranker in tests. */
  rerankDeps?: RerankDeps;
  /** Inject a deterministic faithfulness judge (retrieval arms). */
  judge?: EvalJudge;
  /** Inject a deterministic answer-quality judge (synthesis arms). */
  answerJudge?: AnswerJudge;
  /** Seam for the production judges + synthesis graphs to use a fake chat model. */
  buildChatModel?: BuildChatModel;
};

type Variant = "a" | "b";

const ZERO_TRACE = "0".repeat(32);

/** Project a synthesis tool's thin citations to the eval citation shape. */
function toEvalCitations(
  cites: { n: number; title: string | null; source_url: string; score: number }[],
): EvalCitation[] {
  return cites.map((c) => ({ n: c.n, title: c.title, url: c.source_url, score: c.score }));
}

type ArmOutcome =
  | { metricKind: "retrieval"; hits: SearchHit[] }
  | { metricKind: "answer"; answer: string; citations: EvalCitation[] };

/** Run one resolved arm's tool for a query, returning hits or prose+citations. */
async function runTool(
  resolved: ResolvedArm,
  query: string,
  runId: string,
  deps: RunEvalDeps,
): Promise<{ outcome: ArmOutcome; traceId: string | null; latencyMs: number }> {
  const startedAt = Date.now();
  return tracer.startActiveSpan("eval.arm", async (span) => {
    try {
      const tid = span.spanContext().traceId;
      const traceId = tid && tid !== ZERO_TRACE ? tid : null;
      const attribution = {
        collectionId: resolved.collectionIds[0] ?? null,
        toolName: resolved.tool,
        evalRunId: runId,
      };
      const types = resolved.types ?? undefined;
      const tags = resolved.tags ?? undefined;
      const formats = resolved.formats ?? undefined;
      const tagCeiling = resolved.tagCeiling ?? undefined;
      const rerank = resolved.rerankModelId
        ? (hits: SearchHit[], topN: number) =>
            rerankHits(
              { rerankModelId: resolved.rerankModelId!, query, hits, topN, attribution },
              deps.rerankDeps,
            )
        : undefined;

      let outcome: ArmOutcome;
      switch (resolved.tool) {
        case "search_knowledge": {
          let hits = await searchKnowledge(
            {
              collectionIds: resolved.collectionIds,
              query,
              topK: resolved.topK,
              expand: resolved.mode === "broad",
              types,
              tags,
              formats,
              tagCeiling,
              embeddingModelId: resolved.embeddingModelId,
              attribution,
            },
            deps.searchDeps,
          );
          if (rerank) hits = await rerank(hits, resolved.topK);
          outcome = { metricKind: "retrieval", hits };
          break;
        }
        case "deep_retrieve": {
          let hits = await runDeepRetrieve(
            {
              query,
              collectionIds: resolved.collectionIds,
              embeddingModelId: resolved.embeddingModelId,
              completionModelId: resolved.completionModelId!,
              topK: resolved.topK,
              maxHops: resolved.maxHops,
              types,
              tags,
              formats,
              tagCeiling,
              attribution,
            },
            { searchDeps: deps.searchDeps, buildChatModel: deps.buildChatModel },
          );
          if (rerank) hits = await rerank(hits, resolved.topK);
          outcome = { metricKind: "retrieval", hits };
          break;
        }
        case "overview": {
          const res = await runOverview(
            {
              query,
              collectionIds: resolved.collectionIds,
              embeddingModelId: resolved.embeddingModelId,
              completionModelId: resolved.completionModelId!,
              topK: resolved.topK,
              types,
              tagCeiling,
              attribution,
            },
            { searchDeps: deps.searchDeps, buildChatModel: deps.buildChatModel, rerank },
          );
          outcome = {
            metricKind: "answer",
            answer: res.answer,
            citations: toEvalCitations(res.citations),
          };
          break;
        }
        case "deep_research": {
          const res = await runDeepResearch(
            {
              query,
              collectionIds: resolved.collectionIds,
              embeddingModelId: resolved.embeddingModelId,
              completionModelId: resolved.completionModelId!,
              maxSubQuestions: Math.min(resolved.topK, 6),
              perQuestionTopK: 5,
              maxHopsPerQuestion: resolved.maxHops,
              types,
              tags,
              formats,
              tagCeiling,
              attribution,
            },
            { searchDeps: deps.searchDeps, buildChatModel: deps.buildChatModel },
          );
          outcome = {
            metricKind: "answer",
            answer: res.answer,
            citations: toEvalCitations(res.citations),
          };
          break;
        }
      }
      return { outcome, traceId, latencyMs: Date.now() - startedAt };
    } finally {
      span.end();
    }
  });
}

/** Per-variant accumulator — carries whichever metric family the arm uses. */
type ArmAccumulator = {
  metricKind: MetricKind;
  topK: number;
  latencies: number[];
  // retrieval
  retMetrics: ScoredArm[];
  judgeScores: number[];
  // answer (also filled by toolflow arms — final-text citation grounding + judge)
  citationPrecisions: number[];
  citationRecalls: number[];
  answerScores: number[];
  // toolflow — noToolExpected rides along so the rollup can split sub-populations
  toolflow: { score: ToolflowScore; noToolExpected: boolean }[];
};

function newAccumulator(resolved: AnyResolvedArm): ArmAccumulator {
  return {
    metricKind: resolved.metricKind,
    topK: resolved.tool === "assistant_chat" ? 0 : resolved.topK,
    latencies: [],
    retMetrics: [],
    judgeScores: [],
    citationPrecisions: [],
    citationRecalls: [],
    answerScores: [],
    toolflow: [],
  };
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : 0);
const rate = (xs: boolean[]): number => mean(xs.map((x) => (x ? 1 : 0)));

function rollup(acc: ArmAccumulator): ArmRollup {
  const meanLatencyMs = mean(acc.latencies);
  if (acc.metricKind === "toolflow") {
    const scores = acc.toolflow;
    // Sub-populations (see ToolflowRollup): routing metrics over routing-scored
    // questions, no-tool compliance over noToolExpected ones, tool-call rate
    // over everything that SHOULD use tools.
    const toolExpected = scores.filter((s) => !s.noToolExpected);
    const routed = scores.filter((s) => s.score.routingFirstCorrect !== null);
    const noTool = scores.filter((s) => s.noToolExpected);
    return {
      metricKind: "toolflow",
      toolCallRate: rate(toolExpected.map((s) => s.score.knowledgeCalls > 0)),
      ...(routed.length > 0
        ? {
            routingAccuracy: rate(routed.map((s) => s.score.routingFirstCorrect === true)),
            routingAnyRate: rate(routed.map((s) => s.score.routingAnyCorrect === true)),
            meanExtraneousCalls: mean(routed.map((s) => s.score.extraneousCalls ?? 0)),
          }
        : {}),
      ...(noTool.length > 0
        ? { noToolCompliance: rate(noTool.map((s) => s.score.knowledgeCalls === 0)) }
        : {}),
      meanStepsUsed: mean(scores.map((s) => s.score.stepsUsed)),
      meanCitationPrecision: mean(acc.citationPrecisions),
      meanCitationRecall: mean(acc.citationRecalls),
      ...(acc.answerScores.length > 0 ? { meanAnswerScore: mean(acc.answerScores) } : {}),
      meanLatencyMs,
    };
  }
  if (acc.metricKind === "answer") {
    return {
      metricKind: "answer",
      meanCitationPrecision: mean(acc.citationPrecisions),
      meanCitationRecall: mean(acc.citationRecalls),
      ...(acc.answerScores.length > 0 ? { meanAnswerScore: mean(acc.answerScores) } : {}),
      meanLatencyMs,
    };
  }
  const n = acc.retMetrics.length || 1;
  const meanPrecisionAtK: number[] = [];
  for (let i = 0; i < acc.topK; i++) {
    let sum = 0;
    for (const m of acc.retMetrics) sum += m.precisionAtK[i] ?? 0;
    meanPrecisionAtK.push(sum / n);
  }
  return {
    metricKind: "retrieval",
    meanPrecisionAtK,
    meanMrr: acc.retMetrics.reduce((s, m) => s + m.mrr, 0) / n,
    meanNdcg: acc.retMetrics.reduce((s, m) => s + m.ndcg, 0) / n,
    // Averaged over questions the judge actually scored (a failure skips, not zeroes).
    ...(acc.judgeScores.length > 0 ? { meanJudgeScore: mean(acc.judgeScores) } : {}),
    meanLatencyMs,
  };
}

export async function runEval(runId: string, deps: RunEvalDeps = {}): Promise<void> {
  const [run] = await db.select().from(evalRun).where(eq(evalRun.id, runId)).limit(1);
  if (!run) throw new OrphanedJobError(`eval_run ${runId} not found`);

  const [set] = await db.select().from(evalSet).where(eq(evalSet.id, run.evalSetId)).limit(1);
  if (!set) throw new OrphanedJobError(`eval_set ${run.evalSetId} not found`);
  const grain: MatchGrain = set.matchGrain;

  const questions = await db
    .select()
    .from(evalQuestion)
    .where(eq(evalQuestion.evalSetId, run.evalSetId))
    .orderBy(evalQuestion.createdAt, evalQuestion.id);

  const armDefs: { variant: Variant; arm: EvalArm }[] = [{ variant: "a", arm: run.armA }];
  if (run.armB) armDefs.push({ variant: "b", arm: run.armB });

  const log = logger.child({ component: "eval", runId });
  const runStartedAt = Date.now();
  let cancelled = false;
  let judgeFailures = 0;

  await db
    .update(evalRun)
    .set({ status: "running", startedAt: new Date() })
    .where(eq(evalRun.id, runId));

  try {
    // Resolve every arm up front so a bad arm (tool not exposed, ceiling empty,
    // missing endpoint) fails the run cleanly instead of mid-question.
    const arms = await Promise.all(
      armDefs.map(async (a) => ({ ...a, resolved: await resolveArm(a.arm) })),
    );
    const accumulators = new Map<Variant, ArmAccumulator>(
      arms.map((a) => [a.variant, newAccumulator(a.resolved)]),
    );

    // Recipe-backed questions (assistant arms send the built recipe body as the
    // user message) resolve once up front — an unknown recipe id fails the run
    // cleanly instead of mid-question. Resolved at the wire default locale,
    // matching what a downstream client gets.
    const hasAssistant = arms.some((a) => a.resolved.tool === "assistant_chat");
    let recipeBodies: Map<string, string> | null = null;
    if (hasAssistant && questions.some((q) => q.recipeId)) {
      const recipes = resolveStoredRecipes(
        loadConfig().MCP_DEFAULT_LOCALE,
        await loadRecipeOverrides(),
      );
      recipeBodies = new Map(recipes.map((r) => [r.id, r.body]));
      for (const q of questions) {
        if (q.recipeId && !recipeBodies.has(q.recipeId)) {
          throw new Error(
            `a question references unknown recipe "${q.recipeId}" — edit the question or restore the recipe`,
          );
        }
      }
    }

    // Opt-in judges, resolved once per family actually used. Toolflow arms
    // produce a final answer too, so they share the answer judge.
    const hasRetrieval = arms.some((a) => a.resolved.metricKind === "retrieval");
    const hasAnswer = arms.some(
      (a) => a.resolved.metricKind === "answer" || a.resolved.metricKind === "toolflow",
    );
    const attribution = { toolName: "eval", evalRunId: runId };
    const faithfulnessJudge: EvalJudge | null =
      run.judgeCompletionModelId && hasRetrieval
        ? (deps.judge ??
          (await createEvalJudge(run.judgeCompletionModelId, attribution, deps.buildChatModel)))
        : null;
    const answerJudge: AnswerJudge | null =
      run.judgeCompletionModelId && hasAnswer
        ? (deps.answerJudge ??
          (await createAnswerJudge(run.judgeCompletionModelId, attribution, deps.buildChatModel)))
        : null;
    log.info(
      {
        questions: questions.length,
        arms: arms.length,
        faithfulnessJudge: !!faithfulnessJudge,
        answerJudge: !!answerJudge,
      },
      "eval run started",
    );

    for (const question of questions) {
      // Cooperative cancellation at the question boundary.
      if (await isEvalCancelRequested(runId)) {
        cancelled = true;
        break;
      }
      for (const { variant, resolved } of arms) {
        const acc = accumulators.get(variant)!;
        if (resolved.tool === "assistant_chat") {
          // Assistant arms: the host model chooses tools. The user message is
          // the question — or the built recipe body for recipe-backed questions
          // (pre-flight guaranteed the id resolves).
          const userMessage = question.recipeId
            ? substituteVars(recipeBodies!.get(question.recipeId)!, question.recipeArgs ?? {})
            : question.query;
          try {
            const { outcome, traceId, latencyMs } = await runAssistantChat(
              resolved,
              {
                id: question.id,
                userMessage,
                expectedTools: question.expectedTools,
                noToolExpected: question.noToolExpected,
              },
              runId,
              variant,
              { buildChatModel: deps.buildChatModel, searchDeps: deps.searchDeps },
            );
            acc.latencies.push(latencyMs);
            acc.toolflow.push({
              score: outcome.toolflow,
              noToolExpected: question.noToolExpected,
            });
            const { precision, recall } = citationMetrics(
              outcome.citations,
              question.expectedSources,
            );
            acc.citationPrecisions.push(precision);
            acc.citationRecalls.push(recall);
            let answerScore: number | null = null;
            let answerReasoning: string | null = null;
            if (answerJudge) {
              try {
                // Graded against the underlying question, not the recipe body.
                const v = await answerJudge.scoreAnswer(
                  question.query,
                  outcome.answer,
                  outcome.citations,
                  question.referenceAnswer,
                );
                answerScore = v.score;
                answerReasoning = v.reasoning;
                acc.answerScores.push(v.score);
              } catch (e) {
                judgeFailures += 1;
                answerReasoning = judgeFailureReason(e);
                log.warn(
                  { questionId: question.id, variant, err: String(e) },
                  "eval answer judge failed",
                );
              }
            }
            await db.insert(evalResult).values({
              evalRunId: runId,
              evalQuestionId: question.id,
              variant,
              metricKind: "toolflow",
              resolvedCollectionIds: resolved.collectionIds,
              answerText: outcome.answer,
              citations: outcome.citations,
              citationPrecision: precision,
              citationRecall: recall,
              answerScore,
              answerReasoning,
              transcript: outcome.transcript,
              calledAnyTool: outcome.toolflow.calledAnyTool,
              knowledgeCalls: outcome.toolflow.knowledgeCalls,
              routingFirstCorrect: outcome.toolflow.routingFirstCorrect,
              routingAnyCorrect: outcome.toolflow.routingAnyCorrect,
              extraneousCalls: outcome.toolflow.extraneousCalls,
              stepsUsed: outcome.toolflow.stepsUsed,
              traceId,
              latencyMs,
            });
          } catch (err) {
            // Fail-open: a zeroed toolflow result — a crashed/timed-out loop
            // still shows as "didn't route" and the run finishes.
            const message = err instanceof Error ? err.message : String(err);
            log.warn({ questionId: question.id, variant, err: message }, "eval question failed");
            const zero = computeToolflowScore(
              [],
              question.expectedTools,
              question.noToolExpected,
              0,
            );
            acc.toolflow.push({ score: zero, noToolExpected: question.noToolExpected });
            acc.citationPrecisions.push(0);
            acc.citationRecalls.push(0);
            acc.latencies.push(0);
            await db.insert(evalResult).values({
              evalRunId: runId,
              evalQuestionId: question.id,
              variant,
              metricKind: "toolflow",
              resolvedCollectionIds: resolved.collectionIds,
              answerText: "",
              citations: [],
              citationPrecision: 0,
              citationRecall: 0,
              transcript: {
                items: [{ type: "assistant", text: `Run failed: ${message.slice(0, 500)}` }],
                truncated: false,
              },
              calledAnyTool: zero.calledAnyTool,
              knowledgeCalls: zero.knowledgeCalls,
              routingFirstCorrect: zero.routingFirstCorrect,
              routingAnyCorrect: zero.routingAnyCorrect,
              extraneousCalls: zero.extraneousCalls,
              stepsUsed: zero.stepsUsed,
              traceId: null,
              latencyMs: 0,
            });
          }
          continue;
        }
        try {
          const { outcome, traceId, latencyMs } = await runTool(
            resolved,
            question.query,
            runId,
            deps,
          );
          acc.latencies.push(latencyMs);

          if (outcome.metricKind === "retrieval") {
            const scored = scoreArm(outcome.hits, question.expectedSourceIds, resolved.topK, grain);
            acc.retMetrics.push(scored);
            let judgeScore: number | null = null;
            let judgeReasoning: string | null = null;
            if (faithfulnessJudge) {
              try {
                const v = await faithfulnessJudge.scoreFaithfulness(
                  question.query,
                  outcome.hits,
                  question.expectedSources,
                );
                judgeScore = v.score;
                judgeReasoning = v.reasoning;
                acc.judgeScores.push(v.score);
              } catch (e) {
                judgeFailures += 1;
                judgeReasoning = judgeFailureReason(e);
                log.warn({ questionId: question.id, variant, err: String(e) }, "eval judge failed");
              }
            }
            await db.insert(evalResult).values({
              evalRunId: runId,
              evalQuestionId: question.id,
              variant,
              metricKind: "retrieval",
              resolvedCollectionIds: resolved.collectionIds,
              hits: outcome.hits,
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
          } else {
            const { precision, recall } = citationMetrics(
              outcome.citations,
              question.expectedSources,
            );
            acc.citationPrecisions.push(precision);
            acc.citationRecalls.push(recall);
            let answerScore: number | null = null;
            let answerReasoning: string | null = null;
            if (answerJudge) {
              try {
                const v = await answerJudge.scoreAnswer(
                  question.query,
                  outcome.answer,
                  outcome.citations,
                  question.referenceAnswer,
                );
                answerScore = v.score;
                answerReasoning = v.reasoning;
                acc.answerScores.push(v.score);
              } catch (e) {
                judgeFailures += 1;
                answerReasoning = judgeFailureReason(e);
                log.warn(
                  { questionId: question.id, variant, err: String(e) },
                  "eval answer judge failed",
                );
              }
            }
            await db.insert(evalResult).values({
              evalRunId: runId,
              evalQuestionId: question.id,
              variant,
              metricKind: "answer",
              resolvedCollectionIds: resolved.collectionIds,
              answerText: outcome.answer,
              citations: outcome.citations,
              citationPrecision: precision,
              citationRecall: recall,
              answerScore,
              answerReasoning,
              traceId,
              latencyMs,
            });
          }
        } catch (err) {
          // Fail-open: zeroed result so the question still shows and the run finishes.
          const message = err instanceof Error ? err.message : String(err);
          log.warn({ questionId: question.id, variant, err: message }, "eval question failed");
          if (resolved.metricKind === "retrieval") {
            const zeros = new Array<number>(resolved.topK).fill(0);
            acc.retMetrics.push({
              hitIds: [],
              hitScores: [],
              precisionAtK: zeros,
              mrr: 0,
              ndcg: 0,
            });
            acc.latencies.push(0);
            await db.insert(evalResult).values({
              evalRunId: runId,
              evalQuestionId: question.id,
              variant,
              metricKind: "retrieval",
              resolvedCollectionIds: resolved.collectionIds,
              hits: [],
              hitIds: [],
              hitScores: [],
              precisionAtK: zeros,
              mrr: 0,
              ndcg: 0,
              traceId: null,
              latencyMs: 0,
            });
          } else {
            acc.citationPrecisions.push(0);
            acc.citationRecalls.push(0);
            acc.latencies.push(0);
            await db.insert(evalResult).values({
              evalRunId: runId,
              evalQuestionId: question.id,
              variant,
              metricKind: "answer",
              resolvedCollectionIds: resolved.collectionIds,
              answerText: "",
              citations: [],
              citationPrecision: 0,
              citationRecall: 0,
              traceId: null,
              latencyMs: 0,
            });
          }
        }
      }
    }

    if (cancelled) {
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
    await clearEvalCancelKey(runId).catch(() => {});
  }
}

function judgeFailureReason(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return /timed out|timeout|aborted/i.test(m)
    ? "Judge timed out"
    : `Judge unavailable: ${m.slice(0, 160)}`;
}
