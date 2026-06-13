/**
 * Feature/grant cost rollups + feature toggles + feature-scoped caps.
 *
 *   - featureUsageCostSummary folds call phases into features, splits capex/opex
 *   - grantUsageCostSummary attributes serving cost to the api_key that spent it
 *   - feature_setting toggles flip isFeatureEnabled and listFeatureSettings
 *   - a feature:* cost cap blocks the matching feature via assertFeatureCapAllows
 */
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db/client";
import { costCap, featureSetting, usageEvent } from "@/lib/db/schema";
import {
  featureUsageCostSummary,
  grantCostFor,
  grantCostMap,
  grantUsageCostSummary,
} from "@/lib/usage/summary";
import {
  assertFeatureEnabled,
  invalidateFeatureSettingCache,
  isFeatureEnabled,
  listFeatureSettings,
  FeatureDisabledError,
} from "@/lib/usage/feature-settings";
import {
  assertFeatureCapAllows,
  CostCapExceededError,
  invalidateCostCapCache,
} from "@/lib/usage/cost-caps";

const baseRow = {
  kind: "complete" as const,
  provider: "openai" as const,
  modelKind: "completion" as const,
  modelName: "gpt-4o-mini",
  inputTokens: 100,
  outputTokens: 50,
  latencyMs: 100,
};

beforeEach(async () => {
  await db.execute(sql`TRUNCATE usage_event RESTART IDENTITY`);
  await db.execute(sql`TRUNCATE cost_cap`);
  await db.execute(sql`TRUNCATE feature_setting`);
  invalidateFeatureSettingCache();
  invalidateCostCapCache();
});

afterEach(() => {
  invalidateFeatureSettingCache();
  invalidateCostCapCache();
});

describe("featureUsageCostSummary", () => {
  it("folds phases into features and splits capex vs opex", async () => {
    await db.insert(usageEvent).values([
      // indexing (capex) — two phases, one feature
      {
        ...baseRow,
        kind: "embed",
        modelKind: "embedding",
        outputTokens: null,
        callPhase: "crawl-embed",
        costCurrency: "USD",
        costInput: "1",
        costTotal: "1.00000000",
      },
      {
        ...baseRow,
        kind: "embed",
        modelKind: "embedding",
        outputTokens: null,
        callPhase: "file-ingest-embed",
        costCurrency: "USD",
        costInput: "0.5",
        costTotal: "0.50000000",
      },
      // retrieval (opex)
      {
        ...baseRow,
        callPhase: "qa-synth",
        costCurrency: "USD",
        costInput: "0.2",
        costOutput: "0.1",
        costTotal: "0.30000000",
      },
      // operator-assist (opex, optional)
      {
        ...baseRow,
        callPhase: "helper-draft",
        costCurrency: "USD",
        costInput: "0.1",
        costOutput: "0",
        costTotal: "0.10000000",
      },
      // insights (opex, optional) — label + embed
      {
        ...baseRow,
        callPhase: "insights-label",
        costCurrency: "USD",
        costInput: "0.05",
        costOutput: "0",
        costTotal: "0.05000000",
      },
      {
        ...baseRow,
        kind: "embed",
        modelKind: "embedding",
        outputTokens: null,
        callPhase: "insights-embed",
        costCurrency: "USD",
        costInput: "0.02",
        costTotal: "0.02000000",
      },
    ]);

    const summary = await featureUsageCostSummary();

    const byFeature = new Map(summary.buckets.map((b) => [b.feature, b]));
    expect(byFeature.get("indexing")!.costTotal).toBeCloseTo(1.5, 6);
    expect(byFeature.get("indexing")!.calls).toBe(2);
    expect(byFeature.get("retrieval")!.costTotal).toBeCloseTo(0.3, 6);
    expect(byFeature.get("operator-assist")!.costTotal).toBeCloseTo(0.1, 6);
    expect(byFeature.get("insights")!.costTotal).toBeCloseTo(0.07, 6);

    // capex = indexing only; opex = everything else.
    expect(summary.capexByCurrency).toEqual([{ currency: "USD", costTotal: 1.5 }]);
    // opex = retrieval 0.30 + operator-assist 0.10 + insights 0.07
    const opexUsd = summary.opexByCurrency.find((c) => c.currency === "USD")!;
    expect(opexUsd.costTotal).toBeCloseTo(0.47, 6);
  });

  it("counts unknown/legacy phases as otherCalls, not a feature", async () => {
    await db.insert(usageEvent).values([
      {
        ...baseRow,
        callPhase: "qa-synth" as never,
        costCurrency: "USD",
        costInput: "0.1",
        costTotal: "0.10000000",
      },
      // legacy phase dropped from the union — stored as raw text
    ]);
    await db.execute(sql`
      INSERT INTO usage_event (kind, provider, model_kind, model_name, input_tokens, latency_ms, call_phase, cost_currency, cost_input, cost_total)
      VALUES ('complete','openai','completion','m',1,1,'helper-generate','USD','0.10000000','0.10000000')
    `);
    const summary = await featureUsageCostSummary();
    expect(summary.otherCalls).toBe(1);
    expect(summary.buckets.find((b) => b.feature === "retrieval")).toBeTruthy();
  });
});

describe("grantUsageCostSummary", () => {
  it("attributes serving cost to the api_key that spent it; null grants excluded", async () => {
    const grantA = "11111111-1111-1111-1111-111111111111";
    const grantB = "22222222-2222-2222-2222-222222222222";
    await db.insert(usageEvent).values([
      {
        ...baseRow,
        callPhase: "qa-synth",
        apiKeyId: grantA,
        costCurrency: "USD",
        costInput: "1",
        costOutput: "0",
        costTotal: "1.00000000",
      },
      {
        ...baseRow,
        callPhase: "qa-synth",
        apiKeyId: grantA,
        costCurrency: "USD",
        costInput: "0.5",
        costOutput: "0",
        costTotal: "0.50000000",
      },
      {
        ...baseRow,
        callPhase: "qa-synth",
        apiKeyId: grantB,
        costCurrency: "USD",
        costInput: "0.2",
        costOutput: "0",
        costTotal: "0.20000000",
      },
      // No grant (indexing) — must not appear.
      {
        ...baseRow,
        kind: "embed",
        modelKind: "embedding",
        outputTokens: null,
        callPhase: "crawl-embed",
        costCurrency: "USD",
        costInput: "9",
        costTotal: "9.00000000",
      },
    ]);

    const summary = await grantUsageCostSummary();
    const byGrant = new Map(summary.buckets.map((b) => [b.apiKeyId, b]));
    expect(byGrant.size).toBe(2);
    expect(byGrant.get(grantA)!.costTotal).toBeCloseTo(1.5, 6);
    expect(byGrant.get(grantA)!.calls).toBe(2);
    expect(byGrant.get(grantB)!.costTotal).toBeCloseTo(0.2, 6);

    // Per-grant helpers (detail page + listing column).
    const map = await grantCostMap([grantA, grantB]);
    expect(map.get(grantA)).toEqual([{ currency: "USD", costTotal: 1.5 }]);
    const forB = await grantCostFor(grantB);
    expect(forB).toEqual([{ currency: "USD", costTotal: 0.2 }]);
    expect(await grantCostFor("33333333-3333-3333-3333-333333333333")).toEqual([]);
    expect((await grantCostMap([])).size).toBe(0);
  });
});

describe("feature toggles", () => {
  it("defaults to enabled and reflects an explicit off row", async () => {
    expect(await isFeatureEnabled("insights")).toBe(true);
    const before = await listFeatureSettings();
    expect(before.every((s) => s.enabled)).toBe(true);

    await db.insert(featureSetting).values({ feature: "insights", enabled: false });
    invalidateFeatureSettingCache();

    expect(await isFeatureEnabled("insights")).toBe(false);
    await expect(assertFeatureEnabled("insights")).rejects.toBeInstanceOf(FeatureDisabledError);
    expect(await isFeatureEnabled("playground")).toBe(true);

    const after = await listFeatureSettings();
    expect(after.find((s) => s.feature === "insights")!.enabled).toBe(false);
  });
});

describe("feature-scoped caps", () => {
  it("blocks the feature once its 30-day spend reaches the cap", async () => {
    await db.insert(costCap).values({
      scope: "feature:operator-assist",
      currency: "USD",
      amount: "1.00000000",
      enabled: true,
    });
    await db.insert(usageEvent).values([
      {
        ...baseRow,
        callPhase: "helper-draft",
        costCurrency: "USD",
        costInput: "0.6",
        costOutput: "0",
        costTotal: "0.60000000",
      },
      {
        ...baseRow,
        callPhase: "space-setup",
        costCurrency: "USD",
        costInput: "0.6",
        costOutput: "0",
        costTotal: "0.60000000",
      },
    ]);
    invalidateCostCapCache();

    // operator-assist over cap (1.2 >= 1.0) → blocked; insights untouched → allowed.
    await expect(assertFeatureCapAllows("operator-assist")).rejects.toBeInstanceOf(
      CostCapExceededError,
    );
    await expect(assertFeatureCapAllows("insights")).resolves.toBeUndefined();
  });

  it("does not block when under the cap", async () => {
    await db.insert(costCap).values({
      scope: "feature:groundedness",
      currency: "USD",
      amount: "10.00000000",
      enabled: true,
    });
    await db.insert(usageEvent).values([
      {
        ...baseRow,
        callPhase: "qa-groundedness",
        costCurrency: "USD",
        costInput: "1",
        costOutput: "0",
        costTotal: "1.00000000",
      },
    ]);
    invalidateCostCapCache();
    await expect(assertFeatureCapAllows("groundedness")).resolves.toBeUndefined();
  });
});
