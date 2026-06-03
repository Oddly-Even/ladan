/**
 * Eval runner end-to-end (single-arm). Builds a real indexed collection (crawl
 * → ingest → reconcile), authors an eval set + questions, then drives
 * `runEval` directly with a deterministic query embedder (no real provider, no
 * Redis). Asserts the run completes, per-question metrics land on `eval_result`,
 * and the aggregate rollup lands on `eval_run.summary`.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { evalResult, evalRun, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { createEvalRun, createEvalSet, upsertQuestion } from "@/lib/eval/store";
import { runEval } from "@/lib/eval/run-eval";
import { closeQueueConnections } from "@/lib/queue/queues";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";
import { reconcileCollection } from "../helpers/reconcile";

const DIM = 1536;
let fixtureServer: FixtureServer;

afterAll(async () => {
  if (fixtureServer) await fixtureServer.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, completion_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, eval_set, eval_question, eval_run, eval_result RESTART IDENTITY CASCADE`,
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
});
