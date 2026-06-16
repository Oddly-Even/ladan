/**
 * Knowledge-gap mining — the engine behind the "Insikter" surface.
 *
 * Runs periodically on the eval worker. Each pass:
 *   1. Reads the cursor (`gap_mine_state.last_seq`) and selects low-quality
 *      `query_signal` rows since then — zero hits, a weak top score, an error,
 *      or low groundedness — that carry a collection id.
 *   2. Clusters them PER COLLECTION in that collection's embedding space
 *      (queries from different collections never share a centroid), greedily by
 *      cosine similarity, merging into existing open clusters when close enough.
 *   3. Labels each fresh cluster with a theme + suggested action via the
 *      helper-default completion model. No helper model → mining still records
 *      clusters with a fallback label (the most common query).
 *   4. Advances the cursor and prunes `query_signal` rows past the retention
 *      window (`QUERY_SIGNAL_RETENTION_DAYS`).
 *
 * Embedding + labeling are injectable so tests run without a provider.
 */
import { and, asc, eq, gt, isNotNull, lte, or, sql } from "drizzle-orm";
import { embedMany } from "ai";
import { z } from "zod";

import { db } from "@/lib/db/client";
import { collection, embeddingModel, gapCluster, gapMineState, querySignal } from "@/lib/db/schema";
import { embedderForModelRow } from "@/lib/providers/resilient-embedder";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { loadDefaultHelperCompletionModel } from "@/lib/providers/completion-models";
import { runHelperObject } from "@/lib/ai-helpers/helper-completion";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";
import {
  assertCostCapAllows,
  assertFeatureCapAllows,
  CostCapExceededError,
} from "@/lib/usage/cost-caps";
import { assertFeatureEnabled, FeatureDisabledError } from "@/lib/usage/feature-settings";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { rowToEmbeddingPricing } from "@/lib/usage/pricing";
import { llmTelemetry } from "@/lib/usage/telemetry";

const log = logger.child({ component: "gap-mine" });

/** Best top-hit cosine below which a search counts as "weak" (heuristic). */
const LOW_SCORE = 0.3;
/** Groundedness below which an answer counts as poorly supported. */
const LOW_GROUNDEDNESS = 0.5;
/** Cosine similarity at/above which two queries join the same cluster. */
const CLUSTER_SIM = 0.82;
/** Max example queries kept per cluster. */
const MAX_EXAMPLES = 5;
/** Max signals processed per run (cursor resumes if exceeded). */
const BATCH = 5000;

export type SignalKind = "zero_hit" | "low_score" | "error" | "low_groundedness";

export type GapMineDeps = {
  /** Embed texts in one embedding model's space. Injected deterministically in tests. */
  embedTexts?: (
    embeddingModelId: string,
    texts: string[],
    collectionId: string,
  ) => Promise<number[][]>;
  /** Label a cluster from its example queries. Injected deterministically in tests. */
  labelCluster?: (
    queries: string[],
    collectionId: string,
  ) => Promise<{ themeLabel: string; suggestedAction: string }>;
};

type LowSignal = {
  seq: bigint;
  queryText: string;
  collectionId: string;
  kinds: SignalKind[];
};

export async function mineGaps(deps: GapMineDeps = {}): Promise<{
  processed: number;
  clustersTouched: number;
  pruned: number;
}> {
  // Insights is an optional feature: skip the whole pass (quietly) when the
  // operator has turned it off or its cost cap is reached. Background job, so
  // a no-op return beats throwing and churning the queue.
  try {
    await assertFeatureEnabled("insights");
    await assertFeatureCapAllows("insights");
  } catch (err) {
    if (err instanceof FeatureDisabledError || err instanceof CostCapExceededError) {
      log.info({ reason: err.name }, "insights skipped (disabled or cost cap reached)");
      return { processed: 0, clustersTouched: 0, pruned: 0 };
    }
    throw err;
  }

  const lastSeq = await readCursor();

  // Snapshot the current max seq so the cursor can skip past high-quality rows
  // in the tail (which the low-quality filter excludes) instead of re-scanning.
  const [{ maxSeq } = { maxSeq: null }] = await db
    .select({ maxSeq: sql<string | null>`max(${querySignal.seq})` })
    .from(querySignal);

  const rows = await db
    .select({
      seq: querySignal.seq,
      queryText: querySignal.queryText,
      collectionId: querySignal.collectionId,
      result: querySignal.result,
      hitCount: querySignal.hitCount,
      topScore: querySignal.topScore,
      groundedness: querySignal.groundedness,
    })
    .from(querySignal)
    .where(
      and(
        gt(querySignal.seq, lastSeq),
        isNotNull(querySignal.collectionId),
        or(
          eq(querySignal.result, "error"),
          eq(querySignal.hitCount, 0),
          and(isNotNull(querySignal.topScore), lte(querySignal.topScore, LOW_SCORE)),
          and(isNotNull(querySignal.groundedness), lte(querySignal.groundedness, LOW_GROUNDEDNESS)),
        ),
      ),
    )
    .orderBy(asc(querySignal.seq))
    .limit(BATCH);

  const signals: LowSignal[] = rows.map((r) => ({
    seq: r.seq,
    queryText: r.queryText,
    collectionId: r.collectionId!,
    kinds: classify(r),
  }));

  let clustersTouched = 0;
  // Group by collection — each clusters in its own embedding space.
  const byCollection = new Map<string, LowSignal[]>();
  for (const s of signals) {
    const list = byCollection.get(s.collectionId) ?? [];
    list.push(s);
    byCollection.set(s.collectionId, list);
  }
  for (const [collectionId, group] of byCollection) {
    clustersTouched += await mineCollection(collectionId, group, deps);
  }

  // Advance the cursor: to the last row we fetched when capped, else past the
  // whole snapshot so the high-quality tail is not re-scanned next run.
  const capped = rows.length === BATCH;
  const newCursor = capped ? rows[rows.length - 1]!.seq : (parseSeq(maxSeq) ?? lastSeq);
  if (newCursor > lastSeq) await writeCursor(newCursor);

  const pruned = await pruneRetention();

  log.info({ processed: signals.length, clustersTouched, pruned }, "gap-mine pass complete");
  return { processed: signals.length, clustersTouched, pruned };
}

function classify(r: {
  result: "ok" | "error";
  hitCount: number;
  topScore: number | null;
  groundedness: number | null;
}): SignalKind[] {
  const kinds: SignalKind[] = [];
  if (r.result === "error") kinds.push("error");
  if (r.hitCount === 0) kinds.push("zero_hit");
  if (r.topScore != null && r.topScore <= LOW_SCORE) kinds.push("low_score");
  if (r.groundedness != null && r.groundedness <= LOW_GROUNDEDNESS) kinds.push("low_groundedness");
  return kinds;
}

async function mineCollection(
  collectionId: string,
  group: LowSignal[],
  deps: GapMineDeps,
): Promise<number> {
  const [model] = await db
    .select({ embeddingModelId: collection.embeddingModelId, modelKey: embeddingModel.seq })
    .from(collection)
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .where(eq(collection.id, collectionId))
    .limit(1);
  if (!model) {
    log.warn({ collectionId }, "collection or embedding model missing; skipping");
    return 0;
  }

  const texts = group.map((s) => s.queryText);
  const embed = deps.embedTexts ?? defaultEmbedTexts;
  const vectors = await embed(model.embeddingModelId, texts, collectionId);
  if (vectors.length !== group.length) {
    throw new Error(`embedder returned ${vectors.length} vectors for ${group.length} queries`);
  }

  // Seed working clusters from existing OPEN clusters in this collection + space.
  const existing = await db
    .select()
    .from(gapCluster)
    .where(
      and(
        eq(gapCluster.collectionId, collectionId),
        eq(gapCluster.embeddingModelKey, model.modelKey),
        eq(gapCluster.status, "open"),
      ),
    );

  type Working = {
    id: string | null; // null = new this run
    centroid: number[];
    count: number;
    examples: string[];
    kinds: Set<SignalKind>;
    added: number; // how many new members this run
  };
  const working: Working[] = existing.map((c) => ({
    id: c.id,
    centroid: c.centroid,
    count: c.queryCount,
    examples: (c.exampleQueries as string[]) ?? [],
    kinds: new Set((c.signalKinds as SignalKind[]) ?? []),
    added: 0,
  }));

  for (let i = 0; i < group.length; i++) {
    const vec = vectors[i]!;
    const sig = group[i]!;
    let best: Working | null = null;
    let bestSim = CLUSTER_SIM;
    for (const w of working) {
      const sim = cosine(vec, w.centroid);
      if (sim >= bestSim) {
        best = w;
        bestSim = sim;
      }
    }
    if (!best) {
      best = {
        id: null,
        centroid: vec.slice(),
        count: 0,
        examples: [],
        kinds: new Set(),
        added: 0,
      };
      working.push(best);
    } else {
      // Incremental mean: fold the new vector into the centroid.
      const n = best.count + best.added;
      best.centroid = best.centroid.map((c, d) => (c * n + vec[d]!) / (n + 1));
    }
    best.added += 1;
    sig.kinds.forEach((k) => best!.kinds.add(k));
    if (best.examples.length < MAX_EXAMPLES && !best.examples.includes(sig.queryText)) {
      best.examples.push(sig.queryText);
    }
  }

  let touched = 0;
  for (const w of working) {
    if (w.added === 0) continue; // untouched existing cluster
    touched += 1;
    if (w.id) {
      await db
        .update(gapCluster)
        .set({
          centroid: w.centroid,
          queryCount: w.count + w.added,
          exampleQueries: w.examples,
          signalKinds: [...w.kinds],
          lastSeen: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(gapCluster.id, w.id));
    } else {
      const label = await labelOrFallback(w.examples, collectionId, deps);
      await db.insert(gapCluster).values({
        collectionId,
        embeddingModelKey: model.modelKey,
        themeLabel: label.themeLabel,
        suggestedAction: label.suggestedAction,
        exampleQueries: w.examples,
        signalKinds: [...w.kinds],
        queryCount: w.added,
        centroid: w.centroid,
      });
    }
  }
  return touched;
}

async function labelOrFallback(
  queries: string[],
  collectionId: string,
  deps: GapMineDeps,
): Promise<{ themeLabel: string; suggestedAction: string }> {
  const labeler = deps.labelCluster ?? defaultLabelCluster;
  try {
    const out = await labeler(queries, collectionId);
    if (out.themeLabel.trim()) return out;
  } catch (err) {
    log.warn({ err: err instanceof Error ? err.message : String(err) }, "cluster labeling failed");
  }
  // Fallback: the first example query, no AI label.
  const fallback = queries[0] ?? "(unknown)";
  return {
    themeLabel: fallback.slice(0, 80),
    suggestedAction: "Review these questions and add or improve coverage in the knowledge base.",
  };
}

const LabelSchema = z.object({
  themeLabel: z.string(),
  suggestedAction: z.string(),
});

async function defaultLabelCluster(
  queries: string[],
  collectionId: string,
): Promise<{ themeLabel: string; suggestedAction: string }> {
  const helper = await loadDefaultHelperCompletionModel();
  if (!helper) {
    // No helper model configured — caller falls back to the example query.
    return { themeLabel: "", suggestedAction: "" };
  }
  // Operators read these labels in the UI, so pin the output to the questions'
  // own language; the deployment locale is only the tiebreaker for queries too
  // short to tell (e.g. a bare acronym).
  const fallbackLang = loadConfig().MCP_DEFAULT_LOCALE === "en" ? "English" : "Swedish";
  // Routed through the helper runner so the call is recorded (phase
  // `insights-label`) and gated on the insights toggle + cap, like every other
  // helper-model call.
  const { object } = await runHelperObject({
    helperModelId: helper.id,
    schema: LabelSchema,
    system:
      "You analyze questions that a knowledge base answered poorly. Given a cluster of related " +
      "questions, return `themeLabel`: a short (3-8 word) topic label naming what users are asking " +
      "about, and `suggestedAction`: one sentence telling the operator what content to add or fix to " +
      "answer this topic. Be concrete and specific to the questions. " +
      `Write both fields in the same language as the questions (default ${fallbackLang} when unclear). ` +
      "Do not guess or invent a meaning for an ambiguous short query or acronym — if you cannot tell " +
      "what it refers to, keep `themeLabel` literal and say so in `suggestedAction`.",
    prompt: `Questions:\n${queries.map((q) => `- ${q}`).join("\n")}`,
    attribution: { phase: "insights-label", collectionId },
    featureKey: "insights",
  });
  return object;
}

async function defaultEmbedTexts(
  embeddingModelId: string,
  texts: string[],
  collectionId: string,
): Promise<number[][]> {
  const [row] = await db
    .select({
      modelName: embeddingModel.modelName,
      providerCredentialId: embeddingModel.providerCredentialId,
      standbyProviderCredentialId: embeddingModel.standbyProviderCredentialId,
      standbyModelName: embeddingModel.standbyModelName,
      queryPrefix: embeddingModel.queryPrefix,
      pricingCurrency: embeddingModel.pricingCurrency,
      inputPricePerMillion: embeddingModel.inputPricePerMillion,
    })
    .from(embeddingModel)
    .where(eq(embeddingModel.id, embeddingModelId))
    .limit(1);
  if (!row) throw new Error(`embedding_model ${embeddingModelId} not found`);
  await assertCostCapAllows("embedding");
  const cred = await loadProviderCredential(row.providerCredentialId);
  const embedder = await embedderForModelRow({ id: embeddingModelId, ...row });
  const values = row.queryPrefix ? texts.map((t) => `${row.queryPrefix}${t}`) : texts;
  const startedAt = Date.now();
  const { embeddings, usage } = await embedMany({
    model: embedder,
    values,
    experimental_telemetry: llmTelemetry("insights-embed", {
      phase: "insights-embed",
      collectionId,
    }),
  });
  await recordLlmUsage({
    kind: "embed",
    provider: cred?.kind ?? "openai-compatible",
    modelKind: "embedding",
    modelId: embeddingModelId,
    modelName: row.modelName,
    pricing: rowToEmbeddingPricing(row),
    tokens: { inputTokens: usage?.tokens ?? 0 },
    latencyMs: Date.now() - startedAt,
    attribution: { phase: "insights-embed", collectionId },
  });
  return embeddings;
}

async function readCursor(): Promise<bigint> {
  const [row] = await db
    .select({ lastSeq: gapMineState.lastSeq })
    .from(gapMineState)
    .where(eq(gapMineState.id, "singleton"))
    .limit(1);
  return row?.lastSeq ?? 0n;
}

async function writeCursor(seq: bigint): Promise<void> {
  await db
    .insert(gapMineState)
    .values({ id: "singleton", lastSeq: seq, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: gapMineState.id,
      set: { lastSeq: seq, updatedAt: new Date() },
    });
}

async function pruneRetention(): Promise<number> {
  const days = loadConfig().QUERY_SIGNAL_RETENTION_DAYS;
  const deleted = await db
    .delete(querySignal)
    .where(lte(querySignal.ts, sql`NOW() - (${days} * INTERVAL '1 day')`))
    .returning({ id: querySignal.id });
  return deleted.length;
}

function parseSeq(v: string | null): bigint | null {
  if (v == null) return null;
  try {
    return BigInt(v);
  } catch {
    return null;
  }
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
