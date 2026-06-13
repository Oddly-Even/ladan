/**
 * Pure cap-evaluation math (`evaluateCaps` in cost-caps-core):
 *
 *   - ratio / warning (>= 80%) / exceeded (>= 100%) thresholds
 *   - currency isolation: spend in another currency never counts, but is
 *     surfaced in `otherCurrencySpend`
 *   - the `total` scope sums across kinds, kind scopes see only their own
 *   - disabled caps still get ratios (the guard, not the evaluator, skips them)
 *   - output ordering follows CAP_SCOPE_ORDER
 */
import { describe, expect, it } from "vitest";

import {
  CAP_SCOPE_ORDER,
  CostCapExceededError,
  evaluateCaps,
  featureKeyForScope,
  sumFeatureSpend,
  sumSpend,
  type CostCapRow,
  type FeatureSpendBucket,
  type SpendBucket,
} from "@/lib/usage/cost-caps-core";

const cap = (over: Partial<CostCapRow> & Pick<CostCapRow, "scope" | "amount">): CostCapRow => ({
  currency: "USD",
  enabled: true,
  ...over,
});

const bucket = (
  modelKind: SpendBucket["modelKind"],
  costTotal: number,
  currency = "USD",
): SpendBucket => ({ modelKind, currency, costTotal });

describe("evaluateCaps", () => {
  it("computes ratio, warning, and exceeded per threshold", () => {
    const spend = [bucket("completion", 79.99)];

    const [ok] = evaluateCaps([cap({ scope: "completion", amount: 100 })], spend);
    expect(ok!.spend).toBeCloseTo(79.99, 6);
    expect(ok!.ratio).toBeCloseTo(0.7999, 6);
    expect(ok!.warning).toBe(false);
    expect(ok!.exceeded).toBe(false);

    const [warn] = evaluateCaps([cap({ scope: "completion", amount: 99 })], spend);
    expect(warn!.warning).toBe(true);
    expect(warn!.exceeded).toBe(false);

    const [blocked] = evaluateCaps([cap({ scope: "completion", amount: 79.99 })], spend);
    expect(blocked!.exceeded).toBe(true);
    expect(blocked!.warning).toBe(false);
  });

  it("isolates currencies: foreign spend surfaces but never counts", () => {
    const spend = [
      bucket("embedding", 10, "USD"),
      bucket("embedding", 500, "SEK"),
      bucket("embedding", 3, "EUR"),
    ];
    const [status] = evaluateCaps([cap({ scope: "embedding", amount: 20 })], spend);
    expect(status!.spend).toBe(10);
    expect(status!.exceeded).toBe(false);
    // Sorted by amount, largest first.
    expect(status!.otherCurrencySpend).toEqual([
      { currency: "SEK", costTotal: 500 },
      { currency: "EUR", costTotal: 3 },
    ]);
  });

  it("total scope sums across kinds; kind scopes see only their own", () => {
    const spend = [
      bucket("embedding", 4),
      bucket("completion", 5),
      bucket("transcription", 6),
      bucket("rerank", 1),
    ];
    const statuses = evaluateCaps(
      [cap({ scope: "total", amount: 100 }), cap({ scope: "completion", amount: 100 })],
      spend,
    );
    const total = statuses.find((s) => s.scope === "total")!;
    const completion = statuses.find((s) => s.scope === "completion")!;
    expect(total.spend).toBe(16);
    expect(completion.spend).toBe(5);
  });

  it("keeps ratios on disabled caps and passes the flag through", () => {
    const [status] = evaluateCaps(
      [cap({ scope: "embedding", amount: 10, enabled: false })],
      [bucket("embedding", 25)],
    );
    expect(status!.enabled).toBe(false);
    expect(status!.exceeded).toBe(true);
    expect(status!.ratio).toBeCloseTo(2.5, 6);
  });

  it("threads unpricedCalls through and orders output by CAP_SCOPE_ORDER", () => {
    const statuses = evaluateCaps(
      [
        cap({ scope: "rerank", amount: 1 }),
        cap({ scope: "total", amount: 1 }),
        cap({ scope: "transcription", amount: 1 }),
      ],
      [],
      7,
    );
    expect(statuses.map((s) => s.scope)).toEqual(["total", "transcription", "rerank"]);
    expect(statuses.every((s) => s.unpricedCalls === 7)).toBe(true);
    expect(CAP_SCOPE_ORDER[0]).toBe("total");
  });
});

describe("feature-scoped caps", () => {
  const featureBucket = (
    feature: FeatureSpendBucket["feature"],
    costTotal: number,
    currency = "USD",
  ): FeatureSpendBucket => ({ feature, currency, costTotal });

  it("evaluates a feature:* cap against featureSpend, not model-kind spend", () => {
    // A completion model-kind bucket must NOT feed the operator-assist feature cap.
    const modelSpend = [bucket("completion", 1000)];
    const featureSpend = [featureBucket("operator-assist", 7)];
    const [status] = evaluateCaps(
      [cap({ scope: "feature:operator-assist", amount: 10 })],
      modelSpend,
      0,
      featureSpend,
    );
    expect(status!.scope).toBe("feature:operator-assist");
    expect(status!.spend).toBe(7);
    expect(status!.exceeded).toBe(false);
  });

  it("blocks when feature spend reaches the cap, isolated per currency", () => {
    const featureSpend = [
      featureBucket("insights", 50, "USD"),
      featureBucket("insights", 9000, "SEK"),
    ];
    const [status] = evaluateCaps(
      [cap({ scope: "feature:insights", amount: 50 })],
      [],
      0,
      featureSpend,
    );
    expect(status!.exceeded).toBe(true);
    expect(status!.otherCurrencySpend).toEqual([{ currency: "SEK", costTotal: 9000 }]);
  });

  it("orders feature caps after the model-kind caps", () => {
    const statuses = evaluateCaps(
      [
        cap({ scope: "feature:playground", amount: 1 }),
        cap({ scope: "total", amount: 1 }),
        cap({ scope: "embedding", amount: 1 }),
      ],
      [],
      0,
      [],
    );
    expect(statuses.map((s) => s.scope)).toEqual(["total", "embedding", "feature:playground"]);
  });
});

describe("featureKeyForScope", () => {
  it("extracts the key from feature scopes and returns null otherwise", () => {
    expect(featureKeyForScope("feature:insights")).toBe("insights");
    expect(featureKeyForScope("feature:operator-assist")).toBe("operator-assist");
    expect(featureKeyForScope("total")).toBeNull();
    expect(featureKeyForScope("completion")).toBeNull();
  });
});

describe("sumFeatureSpend", () => {
  it("filters by feature and currency", () => {
    const buckets: FeatureSpendBucket[] = [
      { feature: "insights", currency: "USD", costTotal: 5 },
      { feature: "insights", currency: "SEK", costTotal: 80 },
      { feature: "playground", currency: "USD", costTotal: 3 },
    ];
    expect(sumFeatureSpend(buckets, "insights", "USD")).toBe(5);
    expect(sumFeatureSpend(buckets, "insights", "SEK")).toBe(80);
    expect(sumFeatureSpend(buckets, "groundedness", "USD")).toBe(0);
  });
});

describe("sumSpend", () => {
  it("filters by kind and currency; null kind means all kinds", () => {
    const spend = [
      bucket("embedding", 1),
      bucket("completion", 2),
      bucket("completion", 100, "SEK"),
    ];
    expect(sumSpend(spend, "completion", "USD")).toBe(2);
    expect(sumSpend(spend, null, "USD")).toBe(3);
    expect(sumSpend(spend, "completion", "SEK")).toBe(100);
    expect(sumSpend(spend, "transcription", "USD")).toBe(0);
  });
});

describe("CostCapExceededError", () => {
  it("carries the cap facts and a self-explanatory message", () => {
    const err = new CostCapExceededError({
      scope: "transcription",
      capAmount: 50,
      currency: "SEK",
      spend: 51.234,
    });
    expect(err.scope).toBe("transcription");
    expect(err.message).toContain("transcription");
    expect(err.message).toContain("50.00 SEK");
    expect(err.message).toContain("51.23 SEK");
    expect(err.message).toContain("blocked");
  });
});
