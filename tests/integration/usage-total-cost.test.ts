/**
 * Verifies the deployment-wide 30-day cost rollup that powers the dashboard
 * "Costs (30 days)" card.
 *
 *   - Buckets per (modelKind, currency); currencies never summed together.
 *   - Per-currency totals ordered by raw summed amount, largest first.
 *   - Unpriced rows counted separately, never mixed into priced buckets.
 *   - Rows outside the window are excluded.
 */
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db/client";
import { usageEvent } from "@/lib/db/schema";
import { totalUsageCostSummary } from "@/lib/usage/summary";

beforeEach(async () => {
  await db.execute(sql`TRUNCATE usage_event RESTART IDENTITY`);
});

describe("totalUsageCostSummary", () => {
  it("buckets by model kind and currency, totals per currency largest-first", async () => {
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
      },
      {
        kind: "complete",
        provider: "openai",
        modelKind: "completion",
        modelName: "gpt-4o-mini",
        inputTokens: 1000,
        outputTokens: 400,
        costCurrency: "USD",
        costInput: "0.00250000",
        costOutput: "0.00400000",
        costTotal: "0.00650000",
        latencyMs: 500,
        callPhase: "mcp-chat-synth",
      },
      {
        kind: "transcribe",
        provider: "openai-compatible",
        modelKind: "transcription",
        modelName: "whisper-large",
        inputTokens: 0,
        audioSeconds: 120,
        costCurrency: "SEK",
        costInput: "0.40000000",
        costTotal: "0.40000000",
        latencyMs: 9000,
        callPhase: "file-ingest-transcribe",
      },
    ]);

    const summary = await totalUsageCostSummary();
    expect(summary.period).toEqual({ kind: "rolling", days: 30 });

    // Ordering compares raw summed amounts per currency (no conversion):
    // SEK 0.40 > USD 0.0395.
    expect(summary.totalsByCurrency).toHaveLength(2);
    expect(summary.totalsByCurrency[0]).toMatchObject({ currency: "SEK" });
    expect(summary.totalsByCurrency[0]!.costTotal).toBeCloseTo(0.4, 6);
    expect(summary.totalsByCurrency[1]!.costTotal).toBeCloseTo(0.0395, 6);

    const embeddingUsd = summary.buckets.find(
      (b) => b.modelKind === "embedding" && b.currency === "USD",
    )!;
    expect(embeddingUsd.calls).toBe(1);
    expect(embeddingUsd.costTotal).toBeCloseTo(0.02, 6);

    // Both completion phases collapse into one (completion, USD) bucket.
    const completionUsd = summary.buckets.find(
      (b) => b.modelKind === "completion" && b.currency === "USD",
    )!;
    expect(completionUsd.calls).toBe(2);
    expect(completionUsd.costTotal).toBeCloseTo(0.0195, 6);

    expect(summary.unpricedCalls).toBe(0);
  });

  it("counts unpriced rows separately without polluting buckets", async () => {
    await db.insert(usageEvent).values([
      {
        kind: "embed",
        provider: "openai",
        modelKind: "embedding",
        modelName: "unpriced-model",
        inputTokens: 1000,
        latencyMs: 30,
        callPhase: "search-embed",
      },
      {
        kind: "embed",
        provider: "openai",
        modelKind: "embedding",
        modelName: "unpriced-model",
        inputTokens: 2000,
        latencyMs: 30,
        callPhase: "search-embed",
      },
      {
        kind: "embed",
        provider: "openai",
        modelKind: "embedding",
        modelName: "priced-model",
        inputTokens: 500,
        costCurrency: "USD",
        costInput: "0.00001000",
        costTotal: "0.00001000",
        latencyMs: 30,
        callPhase: "crawl-embed",
      },
    ]);

    const summary = await totalUsageCostSummary();
    expect(summary.unpricedCalls).toBe(2);
    expect(summary.buckets).toHaveLength(1);
    expect(summary.buckets[0]!.calls).toBe(1);
    expect(summary.totalsByCurrency).toEqual([{ currency: "USD", costTotal: 0.00001 }]);
  });

  it("excludes rows older than the window and handles an empty ledger", async () => {
    await db.execute(sql`
      INSERT INTO usage_event (
        kind, provider, model_kind, model_name, input_tokens, latency_ms,
        call_phase, cost_currency, cost_input, cost_total, ts
      ) VALUES (
        'embed', 'openai', 'embedding', 'old-model', 999, 10,
        'crawl-embed', 'USD', '9.00000000', '9.00000000', now() - interval '40 days'
      )
    `);

    const summary = await totalUsageCostSummary();
    expect(summary.buckets).toHaveLength(0);
    expect(summary.unpricedCalls).toBe(0);
    expect(summary.totalsByCurrency).toHaveLength(0);
  });
});
