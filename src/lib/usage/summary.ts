/**
 * Read-side aggregates over `usage_event`. Always groups by `cost_currency`
 * so SEK and USD rows stay distinct — Ladan never sums across currencies.
 *
 * Used by the operator detail pages (`/collections/[slug]`,
 * `/mcp-servers/[slug]`) to surface a small "Usage (last 30 days)"
 * section directly next to the entity. Heavier reporting belongs in
 * Phase 2's Grafana panels — these helpers cover the in-app need.
 */
import { and, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { apiKey, usageEvent } from "@/lib/db/schema";
import type { ApiKeySurface } from "@/lib/auth/surfaces";
import type { ModelKind } from "@/lib/usage/types";
import { featureForPhase, isIndexingPhase, type FeatureGroup } from "@/lib/usage/features";
import { comparisonBounds, periodBounds, ROLLING_30, type CostPeriod } from "@/lib/usage/period";
import { mapServicesByGrantIds, type ServiceChannelRef } from "@/lib/services/relations";

export type UsageSummaryRow = {
  phase: string;
  /** ISO-4217 code, or `null` when the underlying model is unpriced. */
  currency: string | null;
  calls: number;
  inputTokens: number;
  /** Sum of output tokens for completion rows; NULL for embedding-only phases. */
  outputTokens: number | null;
  /** Decimal string (numeric(18,8)) or `null` when no row in the bucket carries a price. */
  costTotal: string | null;
};

export type UsageSummary = {
  sinceDays: number;
  rows: UsageSummaryRow[];
};

const DEFAULT_WINDOW_DAYS = 30;

/**
 * Summary scoped by an attribution column. The DB indexes `usage_event`
 * on each of these columns + ts, so the rollup is cheap even at scale.
 */
async function summaryFor(
  whereColumn:
    | typeof usageEvent.collectionId
    | typeof usageEvent.mcpServerId
    | typeof usageEvent.apiKeyId,
  id: string,
  sinceDays = DEFAULT_WINDOW_DAYS,
): Promise<UsageSummary> {
  const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000);

  const rows = await db
    .select({
      phase: usageEvent.callPhase,
      currency: usageEvent.costCurrency,
      calls: sql<number>`count(*)::int`,
      inputTokens: sql<number>`coalesce(sum(${usageEvent.inputTokens}), 0)::int`,
      outputTokens: sql<number | null>`sum(${usageEvent.outputTokens})::int`,
      costTotal: sql<string | null>`sum(${usageEvent.costTotal})`,
    })
    .from(usageEvent)
    .where(and(eq(whereColumn, id), gte(usageEvent.ts, since), isNotNull(whereColumn)))
    .groupBy(usageEvent.callPhase, usageEvent.costCurrency)
    .orderBy(usageEvent.callPhase, usageEvent.costCurrency);

  return { sinceDays, rows };
}

export function collectionUsageSummary(
  collectionId: string,
  sinceDays?: number,
): Promise<UsageSummary> {
  return summaryFor(usageEvent.collectionId, collectionId, sinceDays);
}

export function mcpServerUsageSummary(
  mcpServerId: string,
  sinceDays?: number,
): Promise<UsageSummary> {
  return summaryFor(usageEvent.mcpServerId, mcpServerId, sinceDays);
}

/** Per-phase/currency rollup attributed to one grant — the delivery economy tab. */
export function grantUsageSummary(apiKeyId: string, sinceDays?: number): Promise<UsageSummary> {
  return summaryFor(usageEvent.apiKeyId, apiKeyId, sinceDays);
}

export type TotalCostBucket = {
  modelKind: ModelKind;
  currency: string;
  costTotal: number;
  calls: number;
};

export type TotalCostSummary = {
  period: CostPeriod;
  /** Priced rows only, one bucket per (modelKind, currency). */
  buckets: TotalCostBucket[];
  /** Calls in the window whose model carries no registered price. */
  unpricedCalls: number;
  /** Per-currency totals, largest first. Each currency is first-class — never converted or summed together. */
  totalsByCurrency: Array<{ currency: string; costTotal: number }>;
};

/**
 * Deployment-wide cost rollup across ALL call phases and kinds — the dashboard
 * cost card and the /costs KPIs. Reported over `period` (default rolling-30-day;
 * the display surfaces pass a calendar-month period). One grouped pass bounded
 * by the `usage_event(ts)` index.
 */
export async function totalUsageCostSummary(
  period: CostPeriod = ROLLING_30,
): Promise<TotalCostSummary> {
  const { since, until } = periodBounds(period);

  const rows = await db
    .select({
      modelKind: usageEvent.modelKind,
      currency: usageEvent.costCurrency,
      calls: sql<number>`count(*)::int`,
      costTotal: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
    })
    .from(usageEvent)
    .where(and(gte(usageEvent.ts, since), until ? lt(usageEvent.ts, until) : undefined))
    .groupBy(usageEvent.modelKind, usageEvent.costCurrency)
    .orderBy(usageEvent.modelKind, usageEvent.costCurrency);

  const buckets: TotalCostBucket[] = [];
  let unpricedCalls = 0;
  const byCurrency = new Map<string, number>();
  for (const r of rows) {
    if (!r.currency) {
      unpricedCalls += r.calls;
      continue;
    }
    buckets.push({
      modelKind: r.modelKind as ModelKind,
      currency: r.currency,
      costTotal: r.costTotal,
      calls: r.calls,
    });
    byCurrency.set(r.currency, (byCurrency.get(r.currency) ?? 0) + r.costTotal);
  }

  const totalsByCurrency = [...byCurrency.entries()]
    .map(([currency, costTotal]) => ({ currency, costTotal }))
    .sort((a, b) => b.costTotal - a.costTotal);

  return {
    period,
    buckets,
    unpricedCalls,
    totalsByCurrency,
  };
}

export type CostComparisonRow = {
  currency: string;
  current: number;
  previous: number;
  /** Signed fraction (0.12 = +12%); `null` when the previous period had no spend. */
  deltaPct: number | null;
};

/**
 * Per-currency total spend for `period` alongside the immediately preceding
 * period (previous calendar month, or the prior rolling window), for the
 * period-over-period delta on the headline totals. Currencies stay separate.
 */
export async function totalCostComparison(period: CostPeriod): Promise<CostComparisonRow[]> {
  const cur = periodBounds(period);
  const prev = comparisonBounds(period);

  const sumByCurrency = async (since: Date, until: Date | null) => {
    const rows = await db
      .select({
        currency: usageEvent.costCurrency,
        costTotal: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
      })
      .from(usageEvent)
      .where(
        and(
          gte(usageEvent.ts, since),
          until ? lt(usageEvent.ts, until) : undefined,
          isNotNull(usageEvent.costCurrency),
        ),
      )
      .groupBy(usageEvent.costCurrency);
    const map = new Map<string, number>();
    for (const r of rows) if (r.currency) map.set(r.currency, r.costTotal);
    return map;
  };

  const [current, previous] = await Promise.all([
    sumByCurrency(cur.since, cur.until),
    sumByCurrency(prev.since, prev.until),
  ]);

  const currencies = new Set([...current.keys(), ...previous.keys()]);
  const out: CostComparisonRow[] = [];
  for (const currency of currencies) {
    const c = current.get(currency) ?? 0;
    const p = previous.get(currency) ?? 0;
    out.push({ currency, current: c, previous: p, deltaPct: p > 0 ? (c - p) / p : null });
  }
  return out.sort((a, b) => b.current - a.current);
}

export type FeatureCostBucket = {
  feature: FeatureGroup;
  currency: string;
  costTotal: number;
  calls: number;
};

export type FeatureCostSummary = {
  period: CostPeriod;
  /** One bucket per (feature, currency); priced rows only. */
  buckets: FeatureCostBucket[];
  /** Capex (corpus indexing) vs opex (everything else), per currency. */
  capexByCurrency: Array<{ currency: string; costTotal: number }>;
  opexByCurrency: Array<{ currency: string; costTotal: number }>;
  /** Priced calls whose phase maps to no known feature (legacy rows). */
  otherCalls: number;
  unpricedCalls: number;
  totalsByCurrency: Array<{ currency: string; costTotal: number }>;
};

/**
 * Deployment-wide cost rollup grouped by the operator-facing **feature** that
 * incurred it (the phase→feature mapping in `features.ts`), plus the
 * capex-vs-opex split. Powers the feature breakdown on /usage. One grouped pass
 * over the `usage_event(callPhase, ts)` index; the phase→feature fold is done
 * in JS so the mapping stays in one pure module.
 */
export async function featureUsageCostSummary(
  period: CostPeriod = ROLLING_30,
): Promise<FeatureCostSummary> {
  const { since, until } = periodBounds(period);

  const rows = await db
    .select({
      phase: usageEvent.callPhase,
      currency: usageEvent.costCurrency,
      calls: sql<number>`count(*)::int`,
      costTotal: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
    })
    .from(usageEvent)
    .where(and(gte(usageEvent.ts, since), until ? lt(usageEvent.ts, until) : undefined))
    .groupBy(usageEvent.callPhase, usageEvent.costCurrency);

  const byFeature = new Map<string, FeatureCostBucket>();
  const byCurrency = new Map<string, number>();
  const capexByCurrency = new Map<string, number>();
  const opexByCurrency = new Map<string, number>();
  let unpricedCalls = 0;
  let otherCalls = 0;

  for (const r of rows) {
    if (!r.currency) {
      unpricedCalls += r.calls;
      continue;
    }
    const feature = featureForPhase(r.phase);
    if (!feature) {
      otherCalls += r.calls;
      continue;
    }
    const key = `${feature}:${r.currency}`;
    const existing = byFeature.get(key);
    if (existing) {
      existing.costTotal += r.costTotal;
      existing.calls += r.calls;
    } else {
      byFeature.set(key, {
        feature,
        currency: r.currency,
        costTotal: r.costTotal,
        calls: r.calls,
      });
    }
    byCurrency.set(r.currency, (byCurrency.get(r.currency) ?? 0) + r.costTotal);
    const target = isIndexingPhase(r.phase) ? capexByCurrency : opexByCurrency;
    target.set(r.currency, (target.get(r.currency) ?? 0) + r.costTotal);
  }

  const toSorted = (m: Map<string, number>) =>
    [...m.entries()]
      .map(([currency, costTotal]) => ({ currency, costTotal }))
      .sort((a, b) => b.costTotal - a.costTotal);

  return {
    period,
    buckets: [...byFeature.values()],
    capexByCurrency: toSorted(capexByCurrency),
    opexByCurrency: toSorted(opexByCurrency),
    otherCalls,
    unpricedCalls,
    totalsByCurrency: toSorted(byCurrency),
  };
}

export type GrantCostBucket = {
  apiKeyId: string;
  currency: string;
  costTotal: number;
  calls: number;
};

/**
 * Serving-cost rollup attributed to the grant (`api_key.id`) that incurred it —
 * "who is spending the serving budget". Only rows that carry an `apiKeyId`
 * (MCP wire traffic + completion-endpoint chat); indexing / internal paths are
 * excluded. The page joins `api_key` for human labels.
 */
export async function grantUsageCostSummary(
  period: CostPeriod = ROLLING_30,
): Promise<{ period: CostPeriod; buckets: GrantCostBucket[] }> {
  const { since, until } = periodBounds(period);

  const rows = await db
    .select({
      apiKeyId: usageEvent.apiKeyId,
      currency: usageEvent.costCurrency,
      calls: sql<number>`count(*)::int`,
      costTotal: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
    })
    .from(usageEvent)
    .where(
      and(
        gte(usageEvent.ts, since),
        until ? lt(usageEvent.ts, until) : undefined,
        isNotNull(usageEvent.apiKeyId),
        isNotNull(usageEvent.costCurrency),
      ),
    )
    .groupBy(usageEvent.apiKeyId, usageEvent.costCurrency)
    .orderBy(sql`4 DESC`);

  const buckets: GrantCostBucket[] = [];
  for (const r of rows) {
    if (!r.apiKeyId || !r.currency) continue;
    buckets.push({
      apiKeyId: r.apiKeyId,
      currency: r.currency,
      costTotal: r.costTotal,
      calls: r.calls,
    });
  }
  return { period, buckets };
}

/** Per-currency serving cost for a set of grants, keyed by `api_key.id`. */
export type GrantCostByCurrency = Array<{ currency: string; costTotal: number }>;

export type AccessAmount = { currency: string; costTotal: number };

export type AccessGrantRow = {
  apiKeyId: string;
  /** null when the grant has since been deleted. */
  name: string | null;
  groupLabel: string | null;
  surfaces: ApiKeySurface[];
  /** Per-currency rolling-30d spend, largest first. */
  amounts: AccessAmount[];
  /** Owning service (with channel label) when the grant is a service channel. */
  service: ServiceChannelRef | null;
};

/**
 * The "Cost by access" table data — grant-attributed serving cost (one entry
 * per `api_key`) plus the internal remainder (`apiKeyId IS NULL`: indexing,
 * evaluations, internal jobs), and the per-currency deployment total that backs
 * the share column. Always rolling-30. Shared by the /costs table and its CSV
 * export so they can't drift. Presentation (surface label, "Intern · drift"
 * copy) is the caller's job.
 */
export async function accessCostData(): Promise<{
  grants: AccessGrantRow[];
  internal: AccessAmount[];
  totalByCurrency: Map<string, number>;
}> {
  const [grants, total] = await Promise.all([
    grantUsageCostSummary(ROLLING_30),
    totalUsageCostSummary(ROLLING_30),
  ]);

  const totalByCurrency = new Map(total.totalsByCurrency.map((a) => [a.currency, a.costTotal]));

  const byGrant = new Map<string, Map<string, number>>();
  for (const b of grants.buckets) {
    const m = byGrant.get(b.apiKeyId) ?? new Map<string, number>();
    m.set(b.currency, (m.get(b.currency) ?? 0) + b.costTotal);
    byGrant.set(b.apiKeyId, m);
  }

  // Internal = deployment total − everything attributed to a grant, per currency.
  const internalByCurrency = new Map(totalByCurrency);
  for (const m of byGrant.values()) {
    for (const [currency, cost] of m) {
      internalByCurrency.set(currency, (internalByCurrency.get(currency) ?? 0) - cost);
    }
  }

  const sortAmounts = (m: Map<string, number>): AccessAmount[] =>
    [...m.entries()]
      .map(([currency, costTotal]) => ({ currency, costTotal }))
      .filter((a) => a.costTotal > 0.0000001)
      .sort((a, b) => b.costTotal - a.costTotal);

  const ids = [...byGrant.keys()];
  const [labelRows, serviceByGrant] = ids.length
    ? await Promise.all([
        db
          .select({
            id: apiKey.id,
            name: apiKey.name,
            groupLabel: apiKey.groupLabel,
            surfaces: apiKey.surfaces,
          })
          .from(apiKey)
          .where(inArray(apiKey.id, ids)),
        mapServicesByGrantIds(ids),
      ])
    : [[], new Map<string, ServiceChannelRef>()];
  const labelFor = new Map(labelRows.map((r) => [r.id, r]));

  const grantRows: AccessGrantRow[] = [...byGrant.entries()]
    .map(([apiKeyId, m]): AccessGrantRow => {
      const meta = labelFor.get(apiKeyId);
      return {
        apiKeyId,
        name: meta?.name ?? null,
        groupLabel: meta?.groupLabel ?? null,
        surfaces: meta?.surfaces ?? [],
        amounts: sortAmounts(m),
        service: serviceByGrant.get(apiKeyId) ?? null,
      };
    })
    .filter((r) => r.amounts.length > 0)
    .sort((a, b) => (b.amounts[0]?.costTotal ?? 0) - (a.amounts[0]?.costTotal ?? 0));

  return { grants: grantRows, internal: sortAmounts(internalByCurrency), totalByCurrency };
}

/**
 * Trailing-window serving cost per grant, for a set of api-key ids — backs the
 * cost column on the grants list and the cost line on a grant's detail page.
 * Empty input short-circuits. Currencies stay separate (largest first).
 */
export async function grantCostMap(
  apiKeyIds: string[],
  sinceDays = DEFAULT_WINDOW_DAYS,
): Promise<Map<string, GrantCostByCurrency>> {
  const out = new Map<string, GrantCostByCurrency>();
  if (apiKeyIds.length === 0) return out;
  const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000);

  const rows = await db
    .select({
      apiKeyId: usageEvent.apiKeyId,
      currency: usageEvent.costCurrency,
      costTotal: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
    })
    .from(usageEvent)
    .where(
      and(
        gte(usageEvent.ts, since),
        inArray(usageEvent.apiKeyId, apiKeyIds),
        isNotNull(usageEvent.costCurrency),
      ),
    )
    .groupBy(usageEvent.apiKeyId, usageEvent.costCurrency);

  for (const r of rows) {
    if (!r.apiKeyId || !r.currency) continue;
    const list = out.get(r.apiKeyId) ?? [];
    list.push({ currency: r.currency, costTotal: r.costTotal });
    out.set(r.apiKeyId, list);
  }
  for (const list of out.values()) list.sort((a, b) => b.costTotal - a.costTotal);
  return out;
}

/** Single-grant serving cost (per currency) for the grant detail page. */
export async function grantCostFor(
  apiKeyId: string,
  sinceDays = DEFAULT_WINDOW_DAYS,
): Promise<GrantCostByCurrency> {
  return (await grantCostMap([apiKeyId], sinceDays)).get(apiKeyId) ?? [];
}

export type ModelCostBucket = {
  costTotal: number;
  currency: string;
};

export async function listModelCostSummary(
  sinceDays = DEFAULT_WINDOW_DAYS,
): Promise<Map<string, ModelCostBucket>> {
  const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000);

  const rows = await db
    .select({
      modelId: usageEvent.modelId,
      currency: usageEvent.costCurrency,
      costTotal: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
    })
    .from(usageEvent)
    .where(
      and(
        gte(usageEvent.ts, since),
        isNotNull(usageEvent.modelId),
        sql`${usageEvent.costCurrency} IS NOT NULL`,
      ),
    )
    .groupBy(usageEvent.modelId, usageEvent.costCurrency);

  const result = new Map<string, ModelCostBucket>();
  for (const r of rows) {
    if (!r.modelId || !r.currency) continue;
    const existing = result.get(r.modelId);
    if (!existing || r.costTotal > existing.costTotal) {
      result.set(r.modelId, { costTotal: r.costTotal, currency: r.currency });
    }
  }
  return result;
}
