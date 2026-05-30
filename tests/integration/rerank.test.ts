/**
 * Rerank service — reordering, graceful fallback, and usage/cost recording.
 *
 * The reranker is injected (a deterministic fake) so no real provider is
 * called; `resolveRerankModel` still runs against a real `rerank_model` row
 * so pricing + usage recording exercise the production path.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { usageEvent } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createRerankModel } from "@/lib/providers/rerank-models";
import { rerankHits } from "@/lib/mcp/rerank-service";
import type { RerankClient } from "@/lib/providers/reranker";
import type { SearchHit } from "@/lib/mcp/search-service";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE rerank_model, provider_credential, usage_event RESTART IDENTITY CASCADE`,
  );
});

function hit(id: string, text: string, score: number): SearchHit {
  return {
    text,
    source_url: `https://example.test/${id}`,
    title: id,
    score,
    sourceType: "crawl-page",
    sourceId: id,
    chunkId: id,
    sourceDocumentId: null,
    mimeType: "text/html",
    crawledAt: null,
    publishedAt: null,
    modifiedAt: null,
    collectionSlug: null,
  };
}

async function makeRerankModel() {
  const cred = await createProviderCredential({
    kind: "openai-compatible",
    label: "berget",
    apiKey: "sk-test-berget",
    baseUrl: "https://api.berget.ai/v1",
  });
  return createRerankModel({
    name: "bge-reranker",
    providerCredentialId: cred.id,
    modelName: "bge-reranker-v2-m3",
    pricingCurrency: "SEK",
    pricePerThousandSearches: "2.00000000",
  });
}

describe("rerankHits", () => {
  it("reorders hits by the reranker's scores and trims to topN", async () => {
    const model = await makeRerankModel();
    const hits = [hit("a", "alpha", 0.9), hit("b", "beta", 0.8), hit("c", "gamma", 0.7)];

    // Fake reranker: most relevant is c, then a, then b.
    const fake: RerankClient = {
      rerank: async () => [
        { index: 2, relevanceScore: 0.99 },
        { index: 0, relevanceScore: 0.55 },
        { index: 1, relevanceScore: 0.1 },
      ],
    };

    const out = await rerankHits(
      {
        rerankModelId: model.id,
        query: "q",
        hits,
        topN: 2,
        attribution: { mcpServerId: null, toolName: "search_knowledge" },
      },
      { rerank: fake },
    );

    expect(out.map((h) => h.chunkId)).toEqual(["c", "a"]);
  });

  it("records a rerank usage_event with the per-search cost", async () => {
    const model = await makeRerankModel();
    const hits = [hit("a", "alpha", 0.9), hit("b", "beta", 0.8)];
    const fake: RerankClient = {
      rerank: async () => [{ index: 0, relevanceScore: 0.9 }],
    };

    await rerankHits(
      {
        rerankModelId: model.id,
        query: "q",
        hits,
        topN: 1,
        attribution: { mcpServerId: null, toolName: "deep_retrieve" },
      },
      { rerank: fake },
    );

    const rows = await db.select().from(usageEvent).where(eq(usageEvent.kind, "rerank"));
    expect(rows.length).toBe(1);
    const row = rows[0]!;
    expect(row.modelKind).toBe("rerank");
    expect(row.modelId).toBe(model.id);
    expect(row.outputTokens).toBeNull();
    expect(row.costCurrency).toBe("SEK");
    // One search at 2.00 per 1,000 searches = 0.00200000.
    expect(row.costTotal).toBe("0.00200000");
    expect(row.callPhase).toBe("rerank");
  });

  it("falls back to dense order (trimmed) when the reranker throws", async () => {
    const model = await makeRerankModel();
    const hits = [hit("a", "alpha", 0.9), hit("b", "beta", 0.8), hit("c", "gamma", 0.7)];
    const failing: RerankClient = {
      rerank: async () => {
        throw new Error("provider down");
      },
    };

    const out = await rerankHits(
      {
        rerankModelId: model.id,
        query: "q",
        hits,
        topN: 2,
        attribution: { mcpServerId: null, toolName: "search_knowledge" },
      },
      { rerank: failing },
    );

    // Input order preserved, trimmed to topN.
    expect(out.map((h) => h.chunkId)).toEqual(["a", "b"]);
  });
});
