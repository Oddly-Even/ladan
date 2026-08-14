/**
 * Data access for the eval harness — all DB reads/writes the server actions and
 * pages go through. Kept separate from the actions so the same queries can be
 * unit/integration-tested without the `"use server"` + auth wrapper.
 */
import { and, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { loadApiKeyById } from "@/lib/auth/api-keys";
import {
  collection,
  embeddingModel,
  evalQuestion,
  evalResult,
  evalRun,
  evalSet,
  evalSetCollection,
  usageEvent,
} from "@/lib/db/schema";
import type { EvalArm, EvalRunProgress, ExpectedSource, MatchGrain } from "./types";

/** A collection an eval set can target, with the model it pins (for the same-model constraint). */
export type EvalCollectionOption = {
  id: string;
  name: string;
  embeddingModelId: string;
  modelName: string;
};

/** Collections an eval set can be authored against, each carrying its embedding model. */
export async function listEvalCollectionOptions(): Promise<EvalCollectionOption[]> {
  return db
    .select({
      id: collection.id,
      name: collection.name,
      embeddingModelId: collection.embeddingModelId,
      modelName: embeddingModel.name,
    })
    .from(collection)
    .innerJoin(embeddingModel, eq(collection.embeddingModelId, embeddingModel.id))
    .orderBy(collection.name);
}

export type EvalSetRow = {
  id: string;
  name: string;
  description: string | null;
  matchGrain: MatchGrain;
  /** UX hint only — the grant the set was authored from (service attribution). */
  originGrantId: string | null;
  collections: { id: string; name: string }[];
  questionCount: number;
  runCount: number;
  createdAt: Date;
};

/** All eval sets with their collections + question/run counts for the list. */
export async function listEvalSets(): Promise<EvalSetRow[]> {
  const sets = await db
    .select({
      id: evalSet.id,
      name: evalSet.name,
      description: evalSet.description,
      matchGrain: evalSet.matchGrain,
      originGrantId: evalSet.originGrantId,
      createdAt: evalSet.createdAt,
    })
    .from(evalSet)
    .orderBy(desc(evalSet.createdAt));

  if (sets.length === 0) return [];
  const ids = sets.map((s) => s.id);
  const collectionRows = await db
    .select({
      evalSetId: evalSetCollection.evalSetId,
      id: collection.id,
      name: collection.name,
    })
    .from(evalSetCollection)
    .innerJoin(collection, eq(evalSetCollection.collectionId, collection.id))
    .where(inArray(evalSetCollection.evalSetId, ids))
    .orderBy(collection.name);
  const collsBySet = new Map<string, { id: string; name: string }[]>();
  for (const r of collectionRows) {
    const arr = collsBySet.get(r.evalSetId) ?? [];
    arr.push({ id: r.id, name: r.name });
    collsBySet.set(r.evalSetId, arr);
  }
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
    collections: collsBySet.get(s.id) ?? [],
    questionCount: qBySet.get(s.id) ?? 0,
    runCount: rBySet.get(s.id) ?? 0,
  }));
}

export async function getEvalSet(setId: string) {
  const [set] = await db.select().from(evalSet).where(eq(evalSet.id, setId)).limit(1);
  return set ?? null;
}

/** The collection ids a set is authored against (its search/scoring scope). */
export async function getEvalSetCollectionIds(setId: string): Promise<string[]> {
  const rows = await db
    .select({ collectionId: evalSetCollection.collectionId })
    .from(evalSetCollection)
    .where(eq(evalSetCollection.evalSetId, setId));
  return rows.map((r) => r.collectionId);
}

/** What a set is configured to test — collections, model, grain, origin grant. */
export type EvalSetConfig = {
  collections: { id: string; name: string }[];
  modelName: string | null;
  matchGrain: MatchGrain;
  originGrant: { id: string; name: string } | null;
};

/** The set's configuration summary, for the "what am I testing?" panel on the detail page. */
export async function getEvalSetConfig(setId: string): Promise<EvalSetConfig | null> {
  const set = await getEvalSet(setId);
  if (!set) return null;
  const cols = await db
    .select({ id: collection.id, name: collection.name, modelName: embeddingModel.name })
    .from(evalSetCollection)
    .innerJoin(collection, eq(evalSetCollection.collectionId, collection.id))
    .innerJoin(embeddingModel, eq(collection.embeddingModelId, embeddingModel.id))
    .where(eq(evalSetCollection.evalSetId, setId))
    .orderBy(collection.name);
  let originGrant: { id: string; name: string } | null = null;
  if (set.originGrantId) {
    const key = await loadApiKeyById(set.originGrantId);
    if (key) originGrant = { id: key.id, name: key.name };
  }
  return {
    collections: cols.map((c) => ({ id: c.id, name: c.name })),
    modelName: cols[0]?.modelName ?? null,
    matchGrain: set.matchGrain,
    originGrant,
  };
}

export async function createEvalSet(input: {
  collectionIds: string[];
  name: string;
  description?: string | null;
  matchGrain: MatchGrain;
  originGrantId?: string | null;
}): Promise<{ id: string }> {
  if (input.collectionIds.length === 0) {
    throw new Error("an eval set must target at least one collection");
  }
  // All collections must share one embedding model. Live search can span
  // models (per-model query embedding + rank fusion), but an eval set pins one
  // model so its scores stay comparable across runs. Validate up front for a
  // clean error instead of a runtime mismatch.
  const models = await db
    .select({ embeddingModelId: collection.embeddingModelId })
    .from(collection)
    .where(inArray(collection.id, input.collectionIds));
  if (models.length !== input.collectionIds.length) {
    throw new Error("one or more collections do not exist");
  }
  if (new Set(models.map((m) => m.embeddingModelId)).size > 1) {
    throw new Error("all collections in an eval set must share one embedding model");
  }

  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(evalSet)
      .values({
        name: input.name,
        description: input.description ?? null,
        matchGrain: input.matchGrain,
        originGrantId: input.originGrantId ?? null,
      })
      .returning({ id: evalSet.id });
    await tx
      .insert(evalSetCollection)
      .values(input.collectionIds.map((collectionId) => ({ evalSetId: row!.id, collectionId })));
    return row!;
  });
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
  expectedTools?: string[];
  noToolExpected?: boolean;
  recipeId?: string | null;
  recipeArgs?: Record<string, string> | null;
}): Promise<{ id: string }> {
  if (input.id) {
    const [row] = await db
      .update(evalQuestion)
      .set({
        query: input.query,
        expectedSourceIds: input.expectedSourceIds,
        expectedSources: input.expectedSources ?? [],
        referenceAnswer: input.referenceAnswer ?? null,
        expectedTools: input.expectedTools ?? [],
        noToolExpected: input.noToolExpected ?? false,
        recipeId: input.recipeId ?? null,
        recipeArgs: input.recipeArgs ?? null,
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
      expectedTools: input.expectedTools ?? [],
      noToolExpected: input.noToolExpected ?? false,
      recipeId: input.recipeId ?? null,
      recipeArgs: input.recipeArgs ?? null,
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

/** Eval sets whose collection snapshot includes this collection — the space quality tab. */
export async function listEvalSetsForCollection(collectionId: string) {
  return db
    .select({ id: evalSet.id, name: evalSet.name, createdAt: evalSet.createdAt })
    .from(evalSet)
    .innerJoin(evalSetCollection, eq(evalSetCollection.evalSetId, evalSet.id))
    .where(eq(evalSetCollection.collectionId, collectionId))
    .orderBy(desc(evalSet.createdAt));
}

/**
 * Recent runs whose A or B arm actually exercised this grant — the truthful
 * "how does this delivery score" list for the grant detail's quality tab. The
 * grant lives inside the arm jsonb (`source.apiKeyId`), so this filters on the
 * jsonb path (unindexed; eval_run stays small). `eval_set.originGrantId` is
 * deliberately NOT used here — it is a UX hint, not a record of what ran.
 */
export async function listRunsForGrant(apiKeyId: string, limit = 10) {
  return db
    .select({ run: evalRun, setId: evalSet.id, setName: evalSet.name })
    .from(evalRun)
    .innerJoin(evalSet, eq(evalRun.evalSetId, evalSet.id))
    .where(
      or(
        sql`${evalRun.armA}->'source'->>'apiKeyId' = ${apiKeyId}`,
        sql`${evalRun.armB}->'source'->>'apiKeyId' = ${apiKeyId}`,
      ),
    )
    .orderBy(desc(evalRun.createdAt))
    .limit(limit);
}

/**
 * Latest runs whose A or B arm exercised ANY of these grants — the service
 * page's "how does this service actually score" line (a service's channels are
 * its grants). Same truthfulness rule as `listRunsForGrant`: the arm jsonb is
 * the record of what ran; `originGrantId` is only a hint.
 */
export async function listRunsForGrants(apiKeyIds: string[], limit = 5) {
  if (apiKeyIds.length === 0) return [];
  return db
    .select({ run: evalRun, setId: evalSet.id, setName: evalSet.name })
    .from(evalRun)
    .innerJoin(evalSet, eq(evalRun.evalSetId, evalSet.id))
    .where(
      or(
        ...apiKeyIds.flatMap((apiKeyId) => [
          sql`${evalRun.armA}->'source'->>'apiKeyId' = ${apiKeyId}`,
          sql`${evalRun.armB}->'source'->>'apiKeyId' = ${apiKeyId}`,
        ]),
      ),
    )
    .orderBy(desc(evalRun.createdAt))
    .limit(limit);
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
      expectedSourceIds: evalQuestion.expectedSourceIds,
      expectedSources: evalQuestion.expectedSources,
      referenceAnswer: evalQuestion.referenceAnswer,
      expectedTools: evalQuestion.expectedTools,
      noToolExpected: evalQuestion.noToolExpected,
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
