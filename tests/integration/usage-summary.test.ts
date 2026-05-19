/**
 * Verifies the read-side aggregates that power the operator detail-page
 * "Usage (last 30 days)" section.
 *
 *   - Currencies stay separate (no SEK + USD = NaN-currency).
 *   - Unpriced rows (cost_currency NULL) are surfaced as their own bucket
 *     so operators can spot missing prices.
 *   - Rows outside the time window are excluded.
 */
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db/client";
import { usageEvent } from "@/lib/db/schema";
import { collectionUsageSummary, mcpServerUsageSummary } from "@/lib/usage/summary";

beforeEach(async () => {
  await db.execute(sql`TRUNCATE usage_event RESTART IDENTITY`);
});

describe("collectionUsageSummary", () => {
  it("groups by phase and currency, keeps SEK and USD distinct", async () => {
    const collectionId = randomUUID();
    await db.insert(usageEvent).values([
      {
        kind: "embed",
        provider: "openai",
        modelKind: "embedding",
        modelName: "text-embedding-3-small",
        inputTokens: 1_000_000,
        costCurrency: "USD",
        costInput: "0.02000000",
        costTotal: "0.02000000",
        latencyMs: 50,
        callPhase: "crawl-embed",
        collectionId,
      },
      {
        kind: "embed",
        provider: "openai-compatible",
        modelKind: "embedding",
        modelName: "ai-sweden/embed-base",
        inputTokens: 500_000,
        costCurrency: "SEK",
        costInput: "5.00000000",
        costTotal: "5.00000000",
        latencyMs: 40,
        callPhase: "crawl-embed",
        collectionId,
      },
      {
        kind: "complete",
        provider: "openai",
        modelKind: "completion",
        modelName: "gpt-4o-mini",
        inputTokens: 2000,
        outputTokens: 800,
        costCurrency: "USD",
        costInput: "0.00500000",
        costOutput: "0.00800000",
        costTotal: "0.01300000",
        latencyMs: 700,
        callPhase: "qa-synth",
        collectionId,
      },
    ]);

    const summary = await collectionUsageSummary(collectionId);
    expect(summary.sinceDays).toBe(30);
    expect(summary.rows).toHaveLength(3);

    const usdCrawl = summary.rows.find(
      (r) => r.phase === "crawl-embed" && r.currency === "USD",
    )!;
    expect(usdCrawl.calls).toBe(1);
    expect(usdCrawl.inputTokens).toBe(1_000_000);
    expect(usdCrawl.costTotal).toBe("0.02000000");

    const sekCrawl = summary.rows.find(
      (r) => r.phase === "crawl-embed" && r.currency === "SEK",
    )!;
    expect(sekCrawl.calls).toBe(1);
    expect(sekCrawl.costTotal).toBe("5.00000000");

    const qa = summary.rows.find((r) => r.phase === "qa-synth")!;
    expect(qa.outputTokens).toBe(800);
    expect(qa.costTotal).toBe("0.01300000");
  });

  it("surfaces unpriced rows as their own NULL-currency bucket", async () => {
    const collectionId = randomUUID();
    await db.insert(usageEvent).values({
      kind: "embed",
      provider: "openai",
      modelKind: "embedding",
      modelName: "text-embedding-3-small",
      inputTokens: 1000,
      costCurrency: null,
      costInput: null,
      costTotal: null,
      latencyMs: 30,
      callPhase: "search-embed",
      collectionId,
    });

    const summary = await collectionUsageSummary(collectionId);
    expect(summary.rows).toHaveLength(1);
    expect(summary.rows[0]!.currency).toBeNull();
    expect(summary.rows[0]!.costTotal).toBeNull();
    expect(summary.rows[0]!.inputTokens).toBe(1000);
  });

  it("excludes rows older than the time window", async () => {
    const collectionId = randomUUID();
    // 40 days ago — outside the 30-day default window.
    await db.execute(sql`
      INSERT INTO usage_event (
        kind, provider, model_kind, model_name, input_tokens, latency_ms,
        call_phase, collection_id, ts
      ) VALUES (
        'embed', 'openai', 'embedding', 'old-model', 999, 10,
        'crawl-embed', ${collectionId}::uuid, now() - interval '40 days'
      )
    `);
    // Recent row — inside the window.
    await db.insert(usageEvent).values({
      kind: "embed",
      provider: "openai",
      modelKind: "embedding",
      modelName: "new-model",
      inputTokens: 100,
      latencyMs: 5,
      callPhase: "crawl-embed",
      collectionId,
    });

    const summary = await collectionUsageSummary(collectionId);
    expect(summary.rows).toHaveLength(1);
    expect(summary.rows[0]!.inputTokens).toBe(100);
  });
});

describe("mcpServerUsageSummary", () => {
  it("scopes to the given mcp_server_id, not the collection", async () => {
    const serverA = randomUUID();
    const serverB = randomUUID();
    await db.insert(usageEvent).values([
      {
        kind: "complete",
        provider: "openai",
        modelKind: "completion",
        modelName: "gpt-4o-mini",
        inputTokens: 1000,
        outputTokens: 500,
        latencyMs: 200,
        callPhase: "qa-synth",
        mcpServerId: serverA,
        costCurrency: "USD",
        costInput: "0.00250000",
        costOutput: "0.00500000",
        costTotal: "0.00750000",
      },
      {
        kind: "complete",
        provider: "openai",
        modelKind: "completion",
        modelName: "gpt-4o-mini",
        inputTokens: 2000,
        outputTokens: 1000,
        latencyMs: 300,
        callPhase: "qa-synth",
        mcpServerId: serverB,
        costCurrency: "USD",
        costInput: "0.00500000",
        costOutput: "0.01000000",
        costTotal: "0.01500000",
      },
    ]);

    const a = await mcpServerUsageSummary(serverA);
    const b = await mcpServerUsageSummary(serverB);
    expect(a.rows).toHaveLength(1);
    expect(a.rows[0]!.calls).toBe(1);
    expect(a.rows[0]!.costTotal).toBe("0.00750000");
    expect(b.rows[0]!.costTotal).toBe("0.01500000");
  });
});
