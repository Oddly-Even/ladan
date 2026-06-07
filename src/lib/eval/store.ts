/**
 * Data access for the eval harness — all DB reads/writes the server actions and
 * pages go through. Kept separate from the actions so the same queries can be
 * unit/integration-tested without the `"use server"` + auth wrapper.
 */
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  embeddingModel,
  evalQuestion,
  evalResult,
  evalRun,
  evalSet,
  usageEvent,
} from "@/lib/db/schema";
import type { EvalArm, EvalRunProgress, ExpectedSource, MatchGrain } from "./types";

export type EmbeddingModelOption = { id: string; name: string };

/** Embedding-model universes an eval set can target. */
export async function listEmbeddingModelOptions(): Promise<EmbeddingModelOption[]> {
  return db
    .select({ id: embeddingModel.id, name: embeddingModel.name })
    .from(embeddingModel)
    .orderBy(embeddingModel.name);
}

export type EvalSetRow = {
  id: string;
  name: string;
  description: string | null;
  matchGrain: MatchGrain;
  embeddingModelId: string;
  embeddingModelName: string | null;
  questionCount: number;
  runCount: number;
  createdAt: Date;
};

/** All eval sets with their embedding-model name + question/run counts for the list. */
export async function listEvalSets(): Promise<EvalSetRow[]> {
  const sets = await db
    .select({
      id: evalSet.id,
      name: evalSet.name,
      description: evalSet.description,
      matchGrain: evalSet.matchGrain,
      embeddingModelId: evalSet.embeddingModelId,
      embeddingModelName: embeddingModel.name,
      createdAt: evalSet.createdAt,
    })
    .from(evalSet)
    .leftJoin(embeddingModel, eq(evalSet.embeddingModelId, embeddingModel.id))
    .orderBy(desc(evalSet.createdAt));

  if (sets.length === 0) return [];
  const ids = sets.map((s) => s.id);
  const [questionCounts, runCounts] = await Promise.all([
    db
      .select({ evalSetId: evalQuestion.evalSetId, count: sql<number>`count(*)::int` })
      .from(evalQuestion)
      .where(inArray(evalQuestion.evalSetId, ids))
      .groupBy(evalQuestion.evalSetId),
    db
      .select({ evalSetId: evalRun.evalSetId, count: sql<number>`count(*)::int` })
      .from(evalRun)
      .where(inArray(evalRun.evalSetId, ids))
      .groupBy(evalRun.evalSetId),
  ]);
  const qBySet = new Map(questionCounts.map((r) => [r.evalSetId, r.count]));
  const rBySet = new Map(runCounts.map((r) => [r.evalSetId, r.count]));
  return sets.map((s) => ({
    ...s,
    questionCount: qBySet.get(s.id) ?? 0,
    runCount: rBySet.get(s.id) ?? 0,
  }));
}

export async function getEvalSet(setId: string) {
  const [set] = await db.select().from(evalSet).where(eq(evalSet.id, setId)).limit(1);
  return set ?? null;
}

export async function createEvalSet(input: {
  embeddingModelId: string;
  name: string;
  description?: string | null;
  matchGrain: MatchGrain;
}): Promise<{ id: string }> {
  const [row] = await db
    .insert(evalSet)
    .values({
      embeddingModelId: input.embeddingModelId,
      name: input.name,
      description: input.description ?? null,
      matchGrain: input.matchGrain,
    })
    .returning({ id: evalSet.id });
  return row!;
}

export async function deleteEvalSet(setId: string): Promise<{ found: boolean }> {
  const rows = await db.delete(evalSet).where(eq(evalSet.id, setId)).returning({ id: evalSet.id });
  return { found: rows.length > 0 };
}

export async function updateEvalSet(
  setId: string,
  input: { name: string },
): Promise<{ id: string } | null> {
  const [row] = await db
    .update(evalSet)
    .set({ name: input.name })
    .where(eq(evalSet.id, setId))
    .returning({ id: evalSet.id });
  return row ?? null;
}

export async function listQuestions(setId: string) {
  return db
    .select()
    .from(evalQuestion)
    .where(eq(evalQuestion.evalSetId, setId))
    .orderBy(evalQuestion.createdAt, evalQuestion.id);
}

export async function upsertQuestion(input: {
  id?: string | null;
  evalSetId: string;
  query: string;
  expectedSourceIds: string[];
  expectedSources?: ExpectedSource[];
  referenceAnswer?: string | null;
}): Promise<{ id: string }> {
  if (input.id) {
    const [row] = await db
      .update(evalQuestion)
      .set({
        query: input.query,
        expectedSourceIds: input.expectedSourceIds,
        expectedSources: input.expectedSources ?? [],
        referenceAnswer: input.referenceAnswer ?? null,
        updatedAt: new Date(),
      })
      .where(and(eq(evalQuestion.id, input.id), eq(evalQuestion.evalSetId, input.evalSetId)))
      .returning({ id: evalQuestion.id });
    if (!row) throw new Error(`eval_question ${input.id} not found`);
    return row;
  }
  const [row] = await db
    .insert(evalQuestion)
    .values({
      evalSetId: input.evalSetId,
      query: input.query,
      expectedSourceIds: input.expectedSourceIds,
      expectedSources: input.expectedSources ?? [],
      referenceAnswer: input.referenceAnswer ?? null,
    })
    .returning({ id: evalQuestion.id });
  return row!;
}

export async function deleteQuestion(input: {
  id: string;
  evalSetId: string;
}): Promise<{ found: boolean }> {
  const rows = await db
    .delete(evalQuestion)
    .where(and(eq(evalQuestion.id, input.id), eq(evalQuestion.evalSetId, input.evalSetId)))
    .returning({ id: evalQuestion.id });
  return { found: rows.length > 0 };
}

/**
 * Create a `queued` eval run for a set against one or two arms. Throws on the
 * partial-unique index if a run is already active for the set (surfaced to the
 * operator as a toast).
 */
export async function createEvalRun(input: {
  evalSetId: string;
  armA: EvalArm;
  armB?: EvalArm | null;
  judgeCompletionModelId?: string | null;
}): Promise<{ id: string }> {
  const set = await getEvalSet(input.evalSetId);
  if (!set) throw new Error(`eval_set ${input.evalSetId} not found`);
  const [row] = await db
    .insert(evalRun)
    .values({
      evalSetId: input.evalSetId,
      armA: input.armA,
      armB: input.armB ?? null,
      judgeCompletionModelId: input.judgeCompletionModelId ?? null,
      status: "queued",
    })
    .returning({ id: evalRun.id });
  return row!;
}

export async function listRuns(setId: string) {
  return db
    .select()
    .from(evalRun)
    .where(eq(evalRun.evalSetId, setId))
    .orderBy(desc(evalRun.createdAt));
}

export async function getRun(runId: string) {
  const [row] = await db.select().from(evalRun).where(eq(evalRun.id, runId)).limit(1);
  return row ?? null;
}

/** A run plus its per-question results joined to the question text, for the results table. */
export async function getRunResults(runId: string) {
  return db
    .select({
      result: evalResult,
      query: evalQuestion.query,
    })
    .from(evalResult)
    .innerJoin(evalQuestion, eq(evalResult.evalQuestionId, evalQuestion.id))
    .where(eq(evalResult.evalRunId, runId))
    .orderBy(evalQuestion.createdAt, evalResult.variant);
}

export type RunCost = { costTotal: number; currency: string };

/**
 * Summed LLM cost (embed + rerank + judge) per eval run, from `usage_event`
 * rows stamped with `eval_run_id`. Mirrors the crawl `runCostsForRuns`: groups
 * by currency and keeps the dominant one (single-currency in practice).
 */
export async function evalRunCosts(runIds: string[]): Promise<Map<string, RunCost>> {
  if (runIds.length === 0) return new Map();
  const rows = await db
    .select({
      runId: usageEvent.evalRunId,
      currency: usageEvent.costCurrency,
      costTotal: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
    })
    .from(usageEvent)
    .where(
      and(
        inArray(usageEvent.evalRunId, runIds),
        isNotNull(usageEvent.evalRunId),
        isNotNull(usageEvent.costCurrency),
      ),
    )
    .groupBy(usageEvent.evalRunId, usageEvent.costCurrency);

  const out = new Map<string, RunCost>();
  for (const r of rows) {
    if (!r.runId || !r.currency) continue;
    const existing = out.get(r.runId);
    if (!existing || r.costTotal > existing.costTotal) {
      out.set(r.runId, { costTotal: r.costTotal, currency: r.currency });
    }
  }
  return out;
}

export async function getRunCost(runId: string): Promise<RunCost | null> {
  return (await evalRunCosts([runId])).get(runId) ?? null;
}

/**
 * Progress of a set's most recent run (any status). `total` = questions × arms;
 * `done` = `eval_result` rows so far. Feeds the live banner, which shows active
 * runs and lingers on the terminal state of a run it watched finish.
 */
export async function getLatestEvalRunProgress(setId: string): Promise<EvalRunProgress | null> {
  const [run] = await db
    .select({ id: evalRun.id, status: evalRun.status, armB: evalRun.armB })
    .from(evalRun)
    .where(eq(evalRun.evalSetId, setId))
    .orderBy(desc(evalRun.createdAt))
    .limit(1);
  if (!run) return null;

  const [questions, results] = await Promise.all([
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(evalQuestion)
      .where(eq(evalQuestion.evalSetId, setId)),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(evalResult)
      .where(eq(evalResult.evalRunId, run.id)),
  ]);
  const arms = run.armB ? 2 : 1;
  return {
    runId: run.id,
    status: run.status,
    done: results[0]?.n ?? 0,
    total: (questions[0]?.n ?? 0) * arms,
  };
}
