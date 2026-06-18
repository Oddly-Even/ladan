/**
 * Pure cost-cap domain logic — no DB imports, unit-testable in the no-DB
 * lane. The stateful guard (cache, queries, `assertCostCapAllows`) lives in
 * `cost-caps.ts`, which re-exports everything here.
 */
import type { ModelKind } from "./types";
import { FEATURE_KEYS, type FeatureKey } from "./features";

/** A `feature:<key>` cap scope, e.g. `"feature:insights"`. */
export type FeatureCapScope = `feature:${FeatureKey}`;

/**
 * `total` caps the whole deployment, the four model kinds cap one kind, and the
 * four `feature:*` scopes cap one optional feature's spend across its call
 * phases. A cap counts only spend in its own currency.
 */
export type CapScope = "total" | ModelKind | FeatureCapScope;

export const FEATURE_CAP_SCOPES: FeatureCapScope[] = FEATURE_KEYS.map(
  (k) => `feature:${k}` as FeatureCapScope,
);

/**
 * Display order for the model-kind cap table on /usage. Feature caps render in
 * the separate feature section, so they are NOT listed here — but they still
 * sort deterministically in `evaluateCaps` via {@link ALL_CAP_SCOPE_ORDER}.
 */
export const CAP_SCOPE_ORDER: CapScope[] = [
  "total",
  "embedding",
  "completion",
  "transcription",
  "rerank",
];

/** Full scope order (model-kind + feature) used to sort `evaluateCaps` output. */
export const ALL_CAP_SCOPE_ORDER: CapScope[] = [...CAP_SCOPE_ORDER, ...FEATURE_CAP_SCOPES];

/** The `FeatureKey` a `feature:*` scope targets, or null for total / model-kind scopes. */
export function featureKeyForScope(scope: CapScope): FeatureKey | null {
  if (!scope.startsWith("feature:")) return null;
  const key = scope.slice("feature:".length) as FeatureKey;
  return FEATURE_KEYS.includes(key) ? key : null;
}

export type CostCapRow = {
  scope: CapScope;
  amount: number;
  currency: string;
  /** Surface an in-app warning once spend crosses 80% of the cap. */
  warnAt80: boolean;
};

export type SpendBucket = {
  modelKind: ModelKind;
  currency: string;
  costTotal: number;
};

/** Trailing-30d spend rolled up per disableable feature — backs the `feature:*` caps. */
export type FeatureSpendBucket = {
  feature: FeatureKey;
  currency: string;
  costTotal: number;
};

export type CapStatus = {
  scope: CapScope;
  /** Surface an in-app warning once spend crosses 80% of the cap. */
  warnAt80: boolean;
  amount: number;
  currency: string;
  /** Trailing-30d spend in the cap's own currency. */
  spend: number;
  /** spend / amount (0 when the cap amount is 0 — the DB forbids that anyway). */
  ratio: number;
  /** ratio >= 1 — the guard blocks new calls (every cap enforces). */
  exceeded: boolean;
  /** 0.8 <= ratio < 1 — surfaced as a warning in the UI. */
  warning: boolean;
  /** Spend in the window that the cap can NOT see (other currencies). */
  otherCurrencySpend: Array<{ currency: string; costTotal: number }>;
  /** Calls in the window with no registered price — never counted. */
  unpricedCalls: number;
};

export class CostCapExceededError extends Error {
  readonly scope: CapScope;
  readonly capAmount: number;
  readonly currency: string;
  readonly spend: number;

  constructor(args: { scope: CapScope; capAmount: number; currency: string; spend: number }) {
    const what = args.scope === "total" ? "" : `${args.scope} `;
    super(
      `Cost cap exceeded: ${args.scope} spend of ${args.spend.toFixed(2)} ${args.currency} ` +
        `over the trailing 30 days has reached the configured cap of ` +
        `${args.capAmount.toFixed(2)} ${args.currency}. New ${what}LLM calls are blocked ` +
        `until the cap is raised or removed, or spend rolls off the 30-day window.`,
    );
    this.name = "CostCapExceededError";
    this.scope = args.scope;
    this.capAmount = args.capAmount;
    this.currency = args.currency;
    this.spend = args.spend;
  }
}

/**
 * Pure cap evaluation — UI/status side. Every configured cap enforces; the
 * `warnAt80` flag only governs whether the UI surfaces an early warning.
 */
export function evaluateCaps(
  caps: CostCapRow[],
  spendBuckets: SpendBucket[],
  unpricedCalls = 0,
  featureSpend: FeatureSpendBucket[] = [],
): CapStatus[] {
  const statuses = caps.map((cap) => {
    const featureKey = featureKeyForScope(cap.scope);
    // Feature caps roll up `featureSpend` (phase-derived); total/model-kind
    // caps roll up `spendBuckets`.
    const scopeBuckets: Array<{ currency: string; costTotal: number }> = featureKey
      ? featureSpend.filter((b) => b.feature === featureKey)
      : cap.scope === "total"
        ? spendBuckets
        : spendBuckets.filter((b) => b.modelKind === cap.scope);
    const spend = scopeBuckets
      .filter((b) => b.currency === cap.currency)
      .reduce((sum, b) => sum + b.costTotal, 0);

    const other = new Map<string, number>();
    for (const b of scopeBuckets) {
      if (b.currency === cap.currency) continue;
      other.set(b.currency, (other.get(b.currency) ?? 0) + b.costTotal);
    }

    const ratio = cap.amount > 0 ? spend / cap.amount : 0;
    return {
      scope: cap.scope,
      warnAt80: cap.warnAt80,
      amount: cap.amount,
      currency: cap.currency,
      spend,
      ratio,
      exceeded: ratio >= 1,
      warning: ratio >= 0.8 && ratio < 1,
      otherCurrencySpend: [...other.entries()]
        .map(([currency, costTotal]) => ({ currency, costTotal }))
        .sort((a, b) => b.costTotal - a.costTotal),
      unpricedCalls,
    };
  });

  statuses.sort(
    (a, b) =>
      ALL_CAP_SCOPE_ORDER.indexOf(a.scope) - ALL_CAP_SCOPE_ORDER.indexOf(b.scope) ||
      a.currency.localeCompare(b.currency),
  );
  return statuses;
}

export function sumSpend(buckets: SpendBucket[], kind: ModelKind | null, currency: string): number {
  return buckets
    .filter((b) => b.currency === currency && (kind === null || b.modelKind === kind))
    .reduce((sum, b) => sum + b.costTotal, 0);
}

export function sumFeatureSpend(
  buckets: FeatureSpendBucket[],
  feature: FeatureKey,
  currency: string,
): number {
  return buckets
    .filter((b) => b.feature === feature && b.currency === currency)
    .reduce((sum, b) => sum + b.costTotal, 0);
}
