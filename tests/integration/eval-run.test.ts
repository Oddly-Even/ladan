/**
 * Eval runner end-to-end. Builds a real indexed collection (crawl → ingest →
 * reconcile) and its auto-paired knowledge endpoint, authors an eval set +
 * questions over the set's collections, then drives `runEval` directly
 * with a deterministic query embedder + chat model (no real provider, no Redis).
 *
 * Covers both metric families: retrieval arms (search_knowledge) score
 * positionally; synthesis arms (overview) score citation grounding + an answer
 * judge. Also covers grant-anchored arms (collection ceiling + capability gate),
 * A/B, cancellation, orphan recovery, progress, and the authoring preview.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { evalResult, evalRun, sourceDocument, usageEvent } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createCollection } from "@/lib/providers/collections";
import { updateMcpServerParameters } from "@/lib/mcp/mcp-servers";
import { createApiKey } from "@/lib/auth/api-keys";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import {
  createEvalRun,
  createEvalSet,
  getEvalSet,
  getLatestEvalRunProgress,
  upsertQuestion,
} from "@/lib/eval/store";
import { runEval, type RunEvalDeps } from "@/lib/eval/run-eval";
import { previewEvalSearch } from "@/lib/eval/preview";
import { cancelEvalRun } from "@/lib/eval/cancel-run";
import { recoverOrphanedEvalRuns } from "@/lib/eval/orphans";
import type { EvalJudge } from "@/lib/eval/judge";
import type { AnswerRollup, ArmRollup, EvalArm, RetrievalRollup } from "@/lib/eval/types";
import { isEvalCancelRequested, requestEvalCancel } from "@/lib/queue/cancel";
import { closeQueueConnections } from "@/lib/queue/queues";
import { closeEvalQueueConnections } from "@/lib/queue/eval-queue";
import { seedCollectionWithEndpoint as createCollectionWithPairedMcp } from "../helpers/seed-collection";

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
    sql`TRUNCATE mcp_server, api_key, collection, embedding_model, completion_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, eval_set, eval_question, eval_run, eval_result, usage_event RESTART IDENTITY CASCADE`,
  );
});

const deterministicQueryEmbed = async (_collectionId: string, q: string) => {
  const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
  const first = out.embeddings[0];
  if (!first) throw new Error("no embedding");
  return first;
};

type SetupResult = {
  collectionId: string;
  embeddingModelId: string;
  endpointId: string;
  endpointSlug: string;
};

/** Crawl + ingest a fixture page into a fresh collection + its paired knowledge endpoint. */
async function setupCollection(slug: string, bodyHtml: string): Promise<SetupResult> {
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
  const { collection: c, mcpServer: endpoint } = await createCollectionWithPairedMcp({
    slug,
    name: `Test ${slug}`,
    embeddingModelId: model.id,
  });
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
  return {
    collectionId: c.id,
    embeddingModelId: model.id,
    endpointId: endpoint.id,
    endpointSlug: endpoint.slug,
  };
}

/** The single indexed document — its id is the document-grain match key. */
async function theDocument(collectionId: string): Promise<{ id: string }> {
  const [doc] = await db
    .select({ id: sourceDocument.id })
    .from(sourceDocument)
    .where(eq(sourceDocument.collectionId, collectionId))
    .limit(1);
  expect(doc).toBeTruthy();
  return { id: doc!.id };
}

/** An endpoint arm (raw universe, no grant narrowing) for one tool. */
function endpointArm(endpointId: string, arm: Omit<EvalArm, "source">): EvalArm {
  return { source: { kind: "endpoint", mcpServerId: endpointId }, ...arm };
}

function asRetrieval(r: ArmRollup): RetrievalRollup {
  if (r.metricKind !== "retrieval") throw new Error("expected retrieval rollup");
  return r;
}
function asAnswer(r: ArmRollup): AnswerRollup {
  if (r.metricKind !== "answer") throw new Error("expected answer rollup");
  return r;
}

describe("runEval — retrieval arm (search_knowledge)", () => {
  it("scores each question, persists results, and writes the run summary", async () => {
    const { collectionId, endpointId } = await setupCollection(
      "eval-basic",
      "<p>Stadshuset har öppet måndag till fredag 08-17. Stängt på helger.</p>",
    );
    const doc = await theDocument(collectionId);

    const set = await createEvalSet({
      collectionIds: [collectionId],
      name: "Opening hours",
      matchGrain: "document",
    });
    // Q1 expects the indexed doc → a hit → perfect metrics.
    await upsertQuestion({
      evalSetId: set.id,
      query: "stadshuset öppettider",
      expectedSourceIds: [doc.id],
    });
    // Q2 expects a doc that doesn't exist → the retrieved doc never matches.
    await upsertQuestion({
      evalSetId: set.id,
      query: "stadshuset öppettider",
      expectedSourceIds: ["00000000-0000-0000-0000-000000000000"],
    });

    const run = await createEvalRun({
      evalSetId: set.id,
      armA: endpointArm(endpointId, {
        tool: "search_knowledge",
        params: { mode: "broad", topK: 5 },
      }),
    });
    await runEval(run.id, { searchDeps: { embedQuery: deterministicQueryEmbed } });

    const [finished] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(finished!.status).toBe("completed");

    const results = await db.select().from(evalResult).where(eq(evalResult.evalRunId, run.id));
    expect(results.length).toBe(2);
    for (const r of results) {
      expect(r.variant).toBe("a");
      expect(r.metricKind).toBe("retrieval");
      expect(r.precisionAtK!.length).toBe(5);
      expect(r.resolvedCollectionIds).toContain(collectionId);
    }

    const hitResult = results.find((r) => r.mrr === 1);
    const missResult = results.find((r) => r.mrr === 0);
    expect(hitResult!.hitIds).toContain(doc.id);
    expect(hitResult!.precisionAtK![0]).toBe(1);
    expect(hitResult!.ndcg).toBeCloseTo(1, 6);
    expect(missResult!.precisionAtK![0]).toBe(0);
    expect(missResult!.ndcg).toBe(0);

    const a = asRetrieval(finished!.summary!.a);
    expect(finished!.summary!.questionCount).toBe(2);
    expect(finished!.summary!.b).toBeUndefined();
    expect(a.meanMrr).toBeCloseTo(0.5, 6);
    expect(a.meanPrecisionAtK.length).toBe(5);
  });

  it("runs both arms when arm B is set and rolls up each at its own top_k", async () => {
    const { collectionId, endpointId } = await setupCollection(
      "eval-ab",
      "<p>Återvinningscentralen tar emot grovavfall och farligt avfall.</p>",
    );
    const doc = await theDocument(collectionId);
    const set = await createEvalSet({
      collectionIds: [collectionId],
      name: "Recycling",
      matchGrain: "document",
    });
    await upsertQuestion({
      evalSetId: set.id,
      query: "återvinningscentral grovavfall",
      expectedSourceIds: [doc.id],
    });

    const run = await createEvalRun({
      evalSetId: set.id,
      armA: endpointArm(endpointId, {
        tool: "search_knowledge",
        params: { mode: "broad", topK: 5 },
      }),
      armB: endpointArm(endpointId, {
        tool: "search_knowledge",
        params: { mode: "precise", topK: 3 },
      }),
    });
    await runEval(run.id, { searchDeps: { embedQuery: deterministicQueryEmbed } });

    const [finished] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(finished!.status).toBe("completed");
    const results = await db.select().from(evalResult).where(eq(evalResult.evalRunId, run.id));
    expect(results.length).toBe(2);
    const a = results.find((r) => r.variant === "a")!;
    const b = results.find((r) => r.variant === "b")!;
    expect(a.precisionAtK!.length).toBe(5);
    expect(b.precisionAtK!.length).toBe(3);
    expect(a.hitIds).toContain(doc.id);
    expect(b.hitIds).toContain(doc.id);

    const summary = finished!.summary!;
    expect(summary.questionCount).toBe(1);
    expect(asRetrieval(summary.a).meanPrecisionAtK.length).toBe(5);
    expect(summary.b).toBeDefined();
    expect(asRetrieval(summary.b!).meanPrecisionAtK.length).toBe(3);
    expect(asRetrieval(summary.b!).meanMrr).toBeCloseTo(1, 6);
  });

  it("layers the faithfulness judge: persists score/reasoning and records usage", async () => {
    const { collectionId, endpointId } = await setupCollection(
      "eval-judge",
      "<p>Du ansöker om bygglov via kommunens e-tjänst.</p>",
    );
    const doc = await theDocument(collectionId);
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
      collectionIds: [collectionId],
      name: "Bygglov",
      matchGrain: "document",
    });
    await upsertQuestion({
      evalSetId: set.id,
      query: "ansöka bygglov",
      expectedSourceIds: [doc.id],
    });

    const run = await createEvalRun({
      evalSetId: set.id,
      armA: endpointArm(endpointId, {
        tool: "search_knowledge",
        params: { mode: "broad", topK: 5 },
      }),
      judgeCompletionModelId: judgeModel.id,
    });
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

    const [finished] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(asRetrieval(finished!.summary!.a).meanJudgeScore).toBeCloseTo(0.75, 6);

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
});

describe("runEval — answer arm (overview)", () => {
  it("scores citation grounding + the answer judge, writes answer metrics", async () => {
    const { collectionId, endpointId, endpointSlug } = await setupCollection(
      "eval-overview",
      "<p>Du ansöker om bygglov via kommunens e-tjänst. Avgiften beror på åtgärden.</p>",
    );
    const doc = await theDocument(collectionId);
    // A completion model for the synthesis + judge; the paired knowledge
    // endpoint needs overview enabled explicitly (search-only by default).
    const cred = await createProviderCredential({
      kind: "openai",
      label: "overview-cred",
      apiKey: "sk-test-overview-XXXX",
    });
    const completion = await createCompletionModel({
      name: "synth",
      providerCredentialId: cred.id,
      modelName: "gpt-4o-mini",
    });
    await updateMcpServerParameters(endpointSlug, {
      collections: ["eval-overview"],
      enable_overview: true,
      overview_model_id: completion.id,
    });

    // Derive the source URL the way the picker would — from a real preview hit —
    // so citation grounding (URL-keyed) matches the overview's citations exactly.
    const preview = await previewEvalSearch(
      {
        collectionIds: [collectionId],
        grain: "document",
        query: "ansöka bygglov",
      },
      { embedQuery: deterministicQueryEmbed },
    );
    const docUrl = preview[0]!.url;

    const set = await createEvalSet({
      collectionIds: [collectionId],
      name: "Bygglov synth",
      matchGrain: "document",
    });
    // expectedSources carries the URL so citation grounding can match.
    await upsertQuestion({
      evalSetId: set.id,
      query: "ansöka bygglov",
      expectedSourceIds: [doc.id],
      expectedSources: [{ id: doc.id, label: "Bygglov", url: docUrl }],
    });

    const run = await createEvalRun({
      evalSetId: set.id,
      armA: endpointArm(endpointId, { tool: "overview", params: { topK: 5 } }),
      judgeCompletionModelId: completion.id,
    });
    await runEval(run.id, {
      searchDeps: { embedQuery: deterministicQueryEmbed },
      buildChatModel: () =>
        deterministicChatModel({ build: () => "Du ansöker om bygglov via kommunens e-tjänst." }),
      answerJudge: {
        scoreAnswer: async () => ({ score: 0.9, reasoning: "Correct and grounded." }),
      },
    });

    const [finished] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(finished!.status).toBe("completed");

    const [result] = await db.select().from(evalResult).where(eq(evalResult.evalRunId, run.id));
    expect(result!.metricKind).toBe("answer");
    expect(result!.answerText && result!.answerText.length).toBeGreaterThan(0);
    // The one retrieved+cited source is the expected one → perfect grounding.
    expect(result!.citationPrecision).toBeCloseTo(1, 6);
    expect(result!.citationRecall).toBeCloseTo(1, 6);
    expect(result!.answerScore).toBeCloseTo(0.9, 6);
    // Retrieval-only columns stay null on an answer row.
    expect(result!.precisionAtK).toBeNull();

    const a = asAnswer(finished!.summary!.a);
    expect(a.meanCitationPrecision).toBeCloseTo(1, 6);
    expect(a.meanCitationRecall).toBeCloseTo(1, 6);
    expect(a.meanAnswerScore).toBeCloseTo(0.9, 6);
  });
});

describe("runEval — grant arm", () => {
  it("resolves the grant's collection ceiling + capability and runs", async () => {
    const { collectionId, endpointId } = await setupCollection(
      "eval-grant",
      "<p>Återvinning i kommunen sker på återvinningscentralen.</p>",
    );
    const doc = await theDocument(collectionId);
    // A grant ceilinged to this collection and the knowledge capability.
    const grant = await createApiKey({
      name: "assistant",
      surfaces: ["mcp"],
      collectionIds: [collectionId],
      capabilities: ["knowledge"],
    });

    const set = await createEvalSet({
      collectionIds: [collectionId],
      name: "Grant",
      matchGrain: "document",
    });
    await upsertQuestion({
      evalSetId: set.id,
      query: "återvinningscentral",
      expectedSourceIds: [doc.id],
    });

    const run = await createEvalRun({
      evalSetId: set.id,
      armA: {
        source: { kind: "grant", apiKeyId: grant.id, mcpServerId: endpointId },
        tool: "search_knowledge",
        params: { mode: "broad", topK: 5 },
      },
    });
    await runEval(run.id, { searchDeps: { embedQuery: deterministicQueryEmbed } });

    const [finished] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(finished!.status).toBe("completed");
    const [result] = await db.select().from(evalResult).where(eq(evalResult.evalRunId, run.id));
    expect(result!.resolvedCollectionIds).toEqual([collectionId]);
    expect(result!.hitIds).toContain(doc.id);
  });

  it("fails the run when the grant doesn't expose the requested tool", async () => {
    const { collectionId, endpointId } = await setupCollection(
      "eval-grant-gate",
      "<p>Bibliotekets öppettider.</p>",
    );
    const doc = await theDocument(collectionId);
    // Grant exposes only `knowledge` — deep_retrieve is gated out.
    const grant = await createApiKey({
      name: "narrow",
      surfaces: ["mcp"],
      collectionIds: [collectionId],
      capabilities: ["knowledge"],
    });
    const set = await createEvalSet({
      collectionIds: [collectionId],
      name: "Gate",
      matchGrain: "document",
    });
    await upsertQuestion({ evalSetId: set.id, query: "öppettider", expectedSourceIds: [doc.id] });

    const run = await createEvalRun({
      evalSetId: set.id,
      armA: {
        source: { kind: "grant", apiKeyId: grant.id, mcpServerId: endpointId },
        tool: "deep_retrieve",
        params: { topK: 5 },
      },
    });
    await expect(
      runEval(run.id, { searchDeps: { embedQuery: deterministicQueryEmbed } }),
    ).rejects.toThrow(/does not expose/i);
    const [finished] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(finished!.status).toBe("failed");
  });
});

describe("runEval — cancellation", () => {
  it("stops cooperatively when cancellation is requested mid-run", async () => {
    const { collectionId, endpointId } = await setupCollection(
      "eval-cancel",
      "<p>Sopsortering i kommunen.</p>",
    );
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
      collectionIds: [collectionId],
      name: "Cancel",
      matchGrain: "document",
    });
    await upsertQuestion({ evalSetId: set.id, query: "sopsortering ett", expectedSourceIds: [] });
    await upsertQuestion({ evalSetId: set.id, query: "sopsortering två", expectedSourceIds: [] });

    const run = await createEvalRun({
      evalSetId: set.id,
      armA: endpointArm(endpointId, {
        tool: "search_knowledge",
        params: { mode: "broad", topK: 5 },
      }),
      judgeCompletionModelId: judgeModel.id,
    });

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
    const results = await db.select().from(evalResult).where(eq(evalResult.evalRunId, run.id));
    expect(results.length).toBe(1);
    expect(calls).toBe(1);
    expect(await isEvalCancelRequested(run.id)).toBe(false);
  });
});

describe("cancelEvalRun", () => {
  it("cancels a queued run and reports not-cancellable for a finished one", async () => {
    const { collectionId, endpointId } = await setupCollection(
      "eval-cancelfn",
      "<p>Bibliotekets öppettider.</p>",
    );
    const set = await createEvalSet({
      collectionIds: [collectionId],
      name: "CancelFn",
      matchGrain: "document",
    });
    await upsertQuestion({ evalSetId: set.id, query: "öppettider", expectedSourceIds: [] });

    const run = await createEvalRun({
      evalSetId: set.id,
      armA: endpointArm(endpointId, { tool: "search_knowledge", params: { topK: 5 } }),
    });
    expect(await cancelEvalRun(run.id)).toBe("cancelled");
    const [afterCancel] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(afterCancel!.status).toBe("cancelled");

    expect(await cancelEvalRun(run.id)).toBe("not-cancellable");
    expect(await cancelEvalRun("00000000-0000-0000-0000-000000000000")).toBe("not-found");
  });

  it("flags a running run for cooperative cancellation", async () => {
    const { collectionId, endpointId } = await setupCollection(
      "eval-cancelrun",
      "<p>Återvinning.</p>",
    );
    const set = await createEvalSet({
      collectionIds: [collectionId],
      name: "CancelRunning",
      matchGrain: "document",
    });
    const run = await createEvalRun({
      evalSetId: set.id,
      armA: endpointArm(endpointId, { tool: "search_knowledge", params: { topK: 5 } }),
    });
    await db.update(evalRun).set({ status: "running" }).where(eq(evalRun.id, run.id));

    expect(await cancelEvalRun(run.id)).toBe("cancelled");
    const [row] = await db.select().from(evalRun).where(eq(evalRun.id, run.id)).limit(1);
    expect(row!.status).toBe("cancelled");
    expect(await isEvalCancelRequested(run.id)).toBe(true);
  });
});

describe("recoverOrphanedEvalRuns", () => {
  it("fails a running run with no live job (worker crashed) and unblocks the set", async () => {
    const { collectionId, endpointId } = await setupCollection(
      "eval-orphan",
      "<p>Parkering i centrum.</p>",
    );
    const set = await createEvalSet({
      collectionIds: [collectionId],
      name: "Orphan",
      matchGrain: "document",
    });
    const run = await createEvalRun({
      evalSetId: set.id,
      armA: endpointArm(endpointId, { tool: "search_knowledge", params: { topK: 5 } }),
    });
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
    const { collectionId, endpointId } = await setupCollection(
      "eval-progress",
      "<p>Innehåll om återvinning.</p>",
    );
    const set = await createEvalSet({
      collectionIds: [collectionId],
      name: "Progress",
      matchGrain: "document",
    });
    await upsertQuestion({ evalSetId: set.id, query: "q1", expectedSourceIds: [] });
    await upsertQuestion({ evalSetId: set.id, query: "q2", expectedSourceIds: [] });

    expect(await getLatestEvalRunProgress(set.id)).toBeNull();

    const run = await createEvalRun({
      evalSetId: set.id,
      armA: endpointArm(endpointId, { tool: "search_knowledge", params: { topK: 5 } }),
      armB: endpointArm(endpointId, {
        tool: "search_knowledge",
        params: { mode: "precise", topK: 5 },
      }),
    });
    const progress = await getLatestEvalRunProgress(set.id);
    expect(progress).toEqual({ runId: run.id, status: "queued", done: 0, total: 4 });
  });
});

describe("createEvalSet — same-model constraint", () => {
  it("rejects collections that don't share an embedding model", async () => {
    const cred = await createProviderCredential({
      kind: "openai",
      label: "samemodel-cred",
      apiKey: "sk-test-samemodel-XXXX",
    });
    const modelA = await createEmbeddingModel({
      name: "model-a",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    const modelB = await createEmbeddingModel({
      name: "model-b",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-large",
      dim: 3072,
    });
    const colA = await createCollection({ slug: "sm-a", name: "A", embeddingModelId: modelA.id });
    const colA2 = await createCollection({
      slug: "sm-a2",
      name: "A2",
      embeddingModelId: modelA.id,
    });
    const colB = await createCollection({ slug: "sm-b", name: "B", embeddingModelId: modelB.id });

    await expect(
      createEvalSet({ collectionIds: [colA.id, colB.id], name: "mixed", matchGrain: "document" }),
    ).rejects.toThrow(/share one embedding model/i);

    // Two collections on the same model is allowed.
    const ok = await createEvalSet({
      collectionIds: [colA.id, colA2.id],
      name: "same",
      matchGrain: "document",
    });
    expect(ok.id).toBeTruthy();
  });

  it("stores originGrantId so the run dialog can default its arm to that grant", async () => {
    const { collectionId } = await setupCollection("eval-origin", "<p>Återvinning.</p>");
    const grant = await createApiKey({ name: "origin-grant" });
    const set = await createEvalSet({
      collectionIds: [collectionId],
      name: "origin",
      matchGrain: "document",
      originGrantId: grant.id,
    });
    const row = await getEvalSet(set.id);
    expect(row!.originGrantId).toBe(grant.id);
  });
});

describe("previewEvalSearch", () => {
  it("returns grain-resolved match ids across the set's collections", async () => {
    const { collectionId } = await setupCollection(
      "eval-preview",
      "<p>Bygglov söker du via kommunens e-tjänst. Avgiften beror på åtgärden.</p>",
    );
    const doc = await theDocument(collectionId);

    const hits = await previewEvalSearch(
      {
        collectionIds: [collectionId],
        grain: "document",
        query: "bygglov avgift",
      },
      { embedQuery: deterministicQueryEmbed },
    );

    expect(hits.length).toBe(1);
    expect(hits[0]!.matchId).toBe(doc.id);
    expect(hits[0]!.url.length).toBeGreaterThan(0);
    const ids = hits.map((h) => h.matchId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("returns [] for a blank query without hitting the embedder", async () => {
    const { collectionId } = await setupCollection("eval-preview-blank", "<p>Innehåll.</p>");
    const hits = await previewEvalSearch(
      { collectionIds: [collectionId], grain: "document", query: "   " },
      {
        embedQuery: () => {
          throw new Error("embedder should not be called for a blank query");
        },
      },
    );
    expect(hits).toEqual([]);
  });
});
