/**
 * Eval runner end-to-end (single-arm). Builds a real indexed collection (crawl
 * → ingest → reconcile), authors an eval set + questions, then drives
 * `runEval` directly with a deterministic query embedder (no real provider, no
 * Redis). Asserts the run completes, per-question metrics land on `eval_result`,
 * and the aggregate rollup lands on `eval_run.summary`.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { evalResult, evalRun, sourceDocument, usageEvent } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import {
  createEvalRun,
  createEvalSet,
  getLatestEvalRunProgress,
  upsertQuestion,
} from "@/lib/eval/store";
import { runEval, type RunEvalDeps } from "@/lib/eval/run-eval";
import { previewEvalSearch } from "@/lib/eval/preview";
import { cancelEvalRun } from "@/lib/eval/cancel-run";
import { recoverOrphanedEvalRuns } from "@/lib/eval/orphans";
import type { EvalJudge } from "@/lib/eval/judge";
import { isEvalCancelRequested, requestEvalCancel } from "@/lib/queue/cancel";
import { closeQueueConnections } from "@/lib/queue/queues";
import { closeEvalQueueConnections } from "@/lib/queue/eval-queue";

import { deterministicChatModel } from "../helpers/deterministic-chat";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";
import { reconcileCollection } from "../helpers/reconcile";

const DIM = 1536;
let fixtureServer: FixtureServer;

afterAll(async () => {
  if (fixtureServer) await fixtureServer.close();
  await closeQueueConnections();
  await closeEvalQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, completion_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, eval_set, eval_question, eval_run, eval_result, usage_event RESTART IDENTITY CASCADE`,
  );
});

const deterministicQueryEmbed = async (_collectionId: string, q: string) => {
  const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
  const first = out.embeddings[0];
  if (!first) throw new Error("no embedding");
  return first;
};

/** Crawl + ingest a single fixture page into a fresh collection. */
async function setupCollection(slug: string, bodyHtml: string) {
  fixtureServer = await startFixtureServer([
    { path: "/page", title: `Page for ${slug}`, bodyHtml },
  ]);
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({ slug, name: `Test ${slug}`, embeddingModelId: model.id });
  const { source } = await createCrawlSourceForCollection(c.slug, {
    url: `${fixtureServer.url}/page`,
    crawlType: "crawl",
    depth: 0,
  });
  const run = await enqueueRun(source.id);
  await processCrawlRun(run.id, {
    embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
  });
  await reconcileCollection(c.id);
  return c;
}

describe("runEval (single-arm)", () => {
  it("scores each question, persists results, and writes the run summary", async () => {
    const collection = await setupCollection(
      "eval-basic",
      "<p>Stadshuset har öppet måndag till fredag 08-17. Stängt på helger.</p>",
    );

    // The one indexed document — its id is the document-grain match id.
    const [doc] = await db
      .select({ id: sourceDocument.id })
      .from(sourceDocument)
      .where(eq(sourceDocument.collectionId, collection.id))
      .limit(1);
    expect(doc).toBeTruthy();

    const set = await createEvalSet({
      collectionId: collection.id,
      name: "Opening hours",
      matchGrain: "document",
    });

    // Q1 expects the indexed doc → a hit → perfect metrics.
    await upsertQuestion({
      evalSetId: set.id,
      query: "stadshuset öppettider",
      expectedSourceIds: [doc!.id],
    });
    // Q2 expects a doc that doesn't exist → the retrieved doc never matches.
    await upsertQuestion({
      evalSetId: set.id,
      query: "stadshuset öppettider",
      expectedSourceIds: ["00000000-0000-0000-0000-000000000000"],
    });

    const run = await createEvalRun({
      evalSetId: set.id,
      configA: { mode: "broad", topK: 5 },
    });

    await runEval(run.id, { searchDeps: { embedQuery: deterministicQueryEmbed } });

    const [finished] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(finished!.status).toBe("completed");
    expect(finished!.finishedAt).toBeTruthy();

    const results = await db.select().from(evalResult).where(eq(evalResult.evalRunId, run.id));
    // Single-arm: one result per question.
    expect(results.length).toBe(2);
    for (const r of results) {
      expect(r.variant).toBe("a");
      expect(r.precisionAtK.length).toBe(5);
    }

    // The hit-expecting question matched at rank 1; the bogus-id one matched nothing.
    const hitResult = results.find((r) => r.mrr === 1);
    const missResult = results.find((r) => r.mrr === 0);
    expect(hitResult).toBeTruthy();
    expect(missResult).toBeTruthy();
    expect(hitResult!.hitIds).toContain(doc!.id);
    expect(hitResult!.precisionAtK[0]).toBe(1);
    expect(hitResult!.ndcg).toBeCloseTo(1, 6);
    expect(missResult!.precisionAtK[0]).toBe(0);
    expect(missResult!.ndcg).toBe(0);

    // Summary rollup: mean MRR over {1, 0} = 0.5, no B arm.
    const summary = finished!.summary!;
    expect(summary.questionCount).toBe(2);
    expect(summary.b).toBeUndefined();
    expect(summary.a.meanMrr).toBeCloseTo(0.5, 6);
    expect(summary.a.meanPrecisionAtK.length).toBe(5);
  });

  it("runs both arms when config_b is set and rolls up each arm at its own top_k", async () => {
    const collection = await setupCollection(
      "eval-ab",
      "<p>Återvinningscentralen tar emot grovavfall och farligt avfall.</p>",
    );
    const [doc] = await db
      .select({ id: sourceDocument.id })
      .from(sourceDocument)
      .where(eq(sourceDocument.collectionId, collection.id))
      .limit(1);

    const set = await createEvalSet({
      collectionId: collection.id,
      name: "Recycling",
      matchGrain: "document",
    });
    await upsertQuestion({
      evalSetId: set.id,
      query: "återvinningscentral grovavfall",
      expectedSourceIds: [doc!.id],
    });

    // Arm A: broad @5; Arm B: precise @3. Same corpus, different configs.
    const run = await createEvalRun({
      evalSetId: set.id,
      configA: { mode: "broad", topK: 5 },
      configB: { mode: "precise", topK: 3 },
    });

    await runEval(run.id, { searchDeps: { embedQuery: deterministicQueryEmbed } });

    const [finished] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(finished!.status).toBe("completed");

    // One question × two variants → two result rows, one per arm.
    const results = await db.select().from(evalResult).where(eq(evalResult.evalRunId, run.id));
    expect(results.length).toBe(2);
    const a = results.find((r) => r.variant === "a")!;
    const b = results.find((r) => r.variant === "b")!;
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    // Each arm's metric arrays are sized to its own top_k.
    expect(a.precisionAtK.length).toBe(5);
    expect(b.precisionAtK.length).toBe(3);

    // Both arms retrieve the one expected doc → perfect on both.
    expect(a.hitIds).toContain(doc!.id);
    expect(b.hitIds).toContain(doc!.id);

    // Summary carries both arms.
    const summary = finished!.summary!;
    expect(summary.questionCount).toBe(1);
    expect(summary.a.meanPrecisionAtK.length).toBe(5);
    expect(summary.b).toBeDefined();
    expect(summary.b!.meanPrecisionAtK.length).toBe(3);
    expect(summary.b!.meanMrr).toBeCloseTo(1, 6);
  });

  it("layers the LLM judge: persists score/reasoning and records usage", async () => {
    const collection = await setupCollection(
      "eval-judge",
      "<p>Du ansöker om bygglov via kommunens e-tjänst.</p>",
    );
    const [doc] = await db
      .select({ id: sourceDocument.id })
      .from(sourceDocument)
      .where(eq(sourceDocument.collectionId, collection.id))
      .limit(1);

    // A completion model for the judge (its own credential — unpriced is fine).
    const cred = await createProviderCredential({
      kind: "openai",
      label: "judge-cred",
      apiKey: "sk-test-judge-XXXX",
    });
    const judgeModel = await createCompletionModel({
      name: "judge",
      providerCredentialId: cred.id,
      modelName: "gpt-4o-mini",
    });

    const set = await createEvalSet({
      collectionId: collection.id,
      name: "Bygglov",
      matchGrain: "document",
    });
    await upsertQuestion({
      evalSetId: set.id,
      query: "ansöka bygglov",
      expectedSourceIds: [doc!.id],
    });

    const run = await createEvalRun({
      evalSetId: set.id,
      configA: { mode: "broad", topK: 5 },
      judgeCompletionModelId: judgeModel.id,
    });

    // Real judge path (createEvalJudge → generateObject → recordLlmUsage), but
    // with a deterministic chat model returning a fixed faithfulness verdict.
    await runEval(run.id, {
      searchDeps: { embedQuery: deterministicQueryEmbed },
      buildChatModel: () =>
        deterministicChatModel({
          build: () => JSON.stringify({ score: 0.75, reasoning: "Passages answer the question." }),
        }),
    });

    const [result] = await db.select().from(evalResult).where(eq(evalResult.evalRunId, run.id));
    expect(result!.judgeScore).toBeCloseTo(0.75, 6);
    expect(result!.judgeReasoning).toBe("Passages answer the question.");

    // The run rollup carries the mean judge score.
    const [finished] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(finished!.summary!.a.meanJudgeScore).toBeCloseTo(0.75, 6);

    // The judge call was billed under the new phase, attributed to the run.
    const usage = await db
      .select({ id: usageEvent.id, evalRunId: usageEvent.evalRunId })
      .from(usageEvent)
      .where(
        and(
          eq(usageEvent.callPhase, "eval-score-faithfulness"),
          eq(usageEvent.modelId, judgeModel.id),
        ),
      );
    expect(usage.length).toBe(1);
    expect(usage[0]!.evalRunId).toBe(run.id);
  });

  it("stops cooperatively when cancellation is requested mid-run", async () => {
    const collection = await setupCollection("eval-cancel", "<p>Sopsortering i kommunen.</p>");
    const cred = await createProviderCredential({
      kind: "openai",
      label: "cancel-judge-cred",
      apiKey: "sk-test-cancel-XXXX",
    });
    const judgeModel = await createCompletionModel({
      name: "cancel-judge",
      providerCredentialId: cred.id,
      modelName: "gpt-4o-mini",
    });
    const set = await createEvalSet({
      collectionId: collection.id,
      name: "Cancel",
      matchGrain: "document",
    });
    await upsertQuestion({ evalSetId: set.id, query: "sopsortering ett", expectedSourceIds: [] });
    await upsertQuestion({ evalSetId: set.id, query: "sopsortering två", expectedSourceIds: [] });

    const run = await createEvalRun({
      evalSetId: set.id,
      configA: { mode: "broad", topK: 5 },
      judgeCompletionModelId: judgeModel.id,
    });

    // Deterministic judge that requests cancellation while scoring Q1, so the
    // loop should break before Q2.
    let calls = 0;
    const judge: EvalJudge = {
      scoreFaithfulness: async () => {
        calls += 1;
        if (calls === 1) await requestEvalCancel(run.id);
        return { score: 1, reasoning: "ok" };
      },
    };
    const deps: RunEvalDeps = { searchDeps: { embedQuery: deterministicQueryEmbed }, judge };

    await runEval(run.id, deps);

    const [finished] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(finished!.status).toBe("cancelled");
    // Only the first question ran; the cancel check broke the loop before Q2.
    const results = await db.select().from(evalResult).where(eq(evalResult.evalRunId, run.id));
    expect(results.length).toBe(1);
    expect(calls).toBe(1);
    // The runner clears the cancel flag on exit.
    expect(await isEvalCancelRequested(run.id)).toBe(false);
  });
});

describe("cancelEvalRun", () => {
  it("cancels a queued run and reports not-cancellable for a finished one", async () => {
    const collection = await setupCollection("eval-cancelfn", "<p>Bibliotekets öppettider.</p>");
    const set = await createEvalSet({
      collectionId: collection.id,
      name: "CancelFn",
      matchGrain: "document",
    });
    await upsertQuestion({ evalSetId: set.id, query: "öppettider", expectedSourceIds: [] });

    // Queued (created but not picked up) → cancellable.
    const run = await createEvalRun({ evalSetId: set.id, configA: { mode: "broad", topK: 5 } });
    expect(await cancelEvalRun(run.id)).toBe("cancelled");
    const [afterCancel] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(afterCancel!.status).toBe("cancelled");

    // Already terminal → not cancellable.
    expect(await cancelEvalRun(run.id)).toBe("not-cancellable");
    expect(await cancelEvalRun("00000000-0000-0000-0000-000000000000")).toBe("not-found");
  });

  it("flags a running run for cooperative cancellation", async () => {
    const collection = await setupCollection("eval-cancelrun", "<p>Återvinning.</p>");
    const set = await createEvalSet({
      collectionId: collection.id,
      name: "CancelRunning",
      matchGrain: "document",
    });
    const run = await createEvalRun({ evalSetId: set.id, configA: { mode: "broad", topK: 5 } });
    await db.update(evalRun).set({ status: "running" }).where(eq(evalRun.id, run.id));

    expect(await cancelEvalRun(run.id)).toBe("cancelled");
    const [row] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(row!.status).toBe("cancelled");
    expect(await isEvalCancelRequested(run.id)).toBe(true);
  });
});

describe("recoverOrphanedEvalRuns", () => {
  it("fails a running run with no live job (worker crashed) and unblocks the set", async () => {
    const collection = await setupCollection("eval-orphan", "<p>Parkering i centrum.</p>");
    const set = await createEvalSet({
      collectionId: collection.id,
      name: "Orphan",
      matchGrain: "document",
    });
    // A run stuck `running` with no enqueued job — exactly the post-crash state.
    const run = await createEvalRun({ evalSetId: set.id, configA: { mode: "broad", topK: 5 } });
    await db.update(evalRun).set({ status: "running" }).where(eq(evalRun.id, run.id));

    const recovered = await recoverOrphanedEvalRuns();
    expect(recovered).toBeGreaterThanOrEqual(1);
    const [row] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(row!.status).toBe("failed");
    expect(row!.error).toMatch(/orphaned/i);
  });
});

describe("getLatestEvalRunProgress", () => {
  it("reports the queued run's total as questions × arms, and null when no runs", async () => {
    const collection = await setupCollection("eval-progress", "<p>Innehåll om återvinning.</p>");
    const set = await createEvalSet({
      collectionId: collection.id,
      name: "Progress",
      matchGrain: "document",
    });
    await upsertQuestion({ evalSetId: set.id, query: "q1", expectedSourceIds: [] });
    await upsertQuestion({ evalSetId: set.id, query: "q2", expectedSourceIds: [] });

    // No runs yet.
    expect(await getLatestEvalRunProgress(set.id)).toBeNull();

    // A/B run, not yet picked up by the worker → queued, 0 of (2 questions × 2 arms).
    const run = await createEvalRun({
      evalSetId: set.id,
      configA: { mode: "broad", topK: 5 },
      configB: { mode: "precise", topK: 5 },
    });
    const progress = await getLatestEvalRunProgress(set.id);
    expect(progress).toEqual({ runId: run.id, status: "queued", done: 0, total: 4 });
  });
});

describe("previewEvalSearch", () => {
  it("returns grain-resolved match ids for the indexed collection", async () => {
    const collection = await setupCollection(
      "eval-preview",
      "<p>Bygglov söker du via kommunens e-tjänst. Avgiften beror på åtgärden.</p>",
    );
    const [doc] = await db
      .select({ id: sourceDocument.id })
      .from(sourceDocument)
      .where(eq(sourceDocument.collectionId, collection.id))
      .limit(1);

    const hits = await previewEvalSearch(
      { collectionId: collection.id, grain: "document", query: "bygglov avgift" },
      { embedQuery: deterministicQueryEmbed },
    );

    // The one indexed document is surfaced, and its matchId is the document id
    // (document grain) — exactly what selecting it would store as expected.
    expect(hits.length).toBe(1);
    expect(hits[0]!.matchId).toBe(doc!.id);
    expect(hits[0]!.label.length).toBeGreaterThan(0);
    expect(hits[0]!.url.length).toBeGreaterThan(0);

    // De-dup invariant: no matchId appears twice.
    const ids = hits.map((h) => h.matchId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("returns [] for a blank query without hitting the embedder", async () => {
    const collection = await setupCollection("eval-preview-blank", "<p>Innehåll.</p>");
    const hits = await previewEvalSearch(
      { collectionId: collection.id, grain: "document", query: "   " },
      {
        embedQuery: () => {
          throw new Error("embedder should not be called for a blank query");
        },
      },
    );
    expect(hits).toEqual([]);
  });
});
