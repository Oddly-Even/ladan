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
    effectiveDate: null,
    authorityTier: "general_web",
    collectionSlug: null,
  };
}

async function makeRerankModel() {
  const cred = await createProviderCredential({
    kind: "openai-compatible",
    label: "rerank-host",
    apiKey: "sk-test-cred",
    baseUrl: "https://llm.example/v1",
  });
  return createRerankModel({
    name: "bge-reranker",
    providerCredentialId: cred.id,
    modelName: "bge-reranker-v2-m3",
    pricingCurrency: "EUR",
    inputPricePerMillion: "0.10000000",
  });
}

describe("rerankHits", () => {
  it("reorders hits by the reranker's scores and trims to topN", async () => {
    const model = await makeRerankModel();
    const hits = [hit("a", "alpha", 0.9), hit("b", "beta", 0.8), hit("c", "gamma", 0.7)];

    // Fake reranker: most relevant is c, then a, then b.
    const fake: RerankClient = {
      rerank: async () => ({
        results: [
          { index: 2, relevanceScore: 0.99 },
          { index: 0, relevanceScore: 0.55 },
          { index: 1, relevanceScore: 0.1 },
        ],
        tokens: 100,
      }),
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

  it("records a rerank usage_event priced on the provider's reported tokens", async () => {
    const model = await makeRerankModel();
    const hits = [hit("a", "alpha", 0.9), hit("b", "beta", 0.8)];
    const fake: RerankClient = {
      rerank: async () => ({ results: [{ index: 0, relevanceScore: 0.9 }], tokens: 1000 }),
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
    expect(row.inputTokens).toBe(1000);
    expect(row.outputTokens).toBeNull();
    expect(row.costCurrency).toBe("EUR");
    // 1000 input tokens at 0.10 per 1M tokens = 0.00010000.
    expect(row.costTotal).toBe("0.00010000");
    expect(row.callPhase).toBe("rerank");
  });

  it("records the call uncosted when the provider omits token usage", async () => {
    const model = await makeRerankModel();
    const hits = [hit("a", "alpha", 0.9), hit("b", "beta", 0.8)];
    // Cohere/Jina-style response: results but no `usage` block → tokens null.
    const fake: RerankClient = {
      rerank: async () => ({ results: [{ index: 1, relevanceScore: 0.9 }], tokens: null }),
    };

    const out = await rerankHits(
      {
        rerankModelId: model.id,
        query: "q",
        hits,
        topN: 1,
        attribution: { mcpServerId: null, toolName: "search_knowledge" },
      },
      { rerank: fake },
    );

    expect(out.map((h) => h.chunkId)).toEqual(["b"]);
    const rows = await db.select().from(usageEvent).where(eq(usageEvent.kind, "rerank"));
    expect(rows.length).toBe(1);
    const row = rows[0]!;
    // input_tokens is NOT NULL (defaults to 0); the uncosted signal is the
    // null cost — we don't fabricate a price against an unknown token count.
    expect(row.inputTokens).toBe(0);
    expect(row.costCurrency).toBeNull();
    expect(row.costTotal).toBeNull();
  });

  it("truncates documents (and query) to the model's max input window before scoring", async () => {
    const cred = await createProviderCredential({
      kind: "openai-compatible",
      label: "rerank-host",
      apiKey: "sk-test-cred",
      baseUrl: "https://llm.example/v1",
    });
    const model = await createRerankModel({
      name: "tiny",
      providerCredentialId: cred.id,
      modelName: "tiny-reranker",
      maxInputTokens: 64,
    });

    let capturedDocs: string[] = [];
    const capturing: RerankClient = {
      rerank: async (_query, documents) => {
        capturedDocs = documents;
        return { results: [{ index: 0, relevanceScore: 0.9 }], tokens: null };
      },
    };

    const long = "x ".repeat(5000); // ~10k chars, far over a 64-token window
    await rerankHits(
      {
        rerankModelId: model.id,
        query: "q",
        hits: [hit("a", long, 0.9)],
        topN: 1,
        attribution: { mcpServerId: null, toolName: "search_knowledge" },
      },
      { rerank: capturing },
    );

    // 64-token window × 2.5 chars/token = 160-char budget; the document must fit.
    expect(capturedDocs[0]!.length).toBeLessThanOrEqual(64 * 2.5);
    expect(capturedDocs[0]!.length).toBeLessThan(long.length);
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
