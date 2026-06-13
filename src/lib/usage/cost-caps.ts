/**
 * Rolling 30-day cost caps over the `usage_event` ledger.
 *
 * Operators configure one row per scope in `cost_cap` (`total` plus the
 * four model kinds). `assertCostCapAllows` is the pre-flight guard called
 * at the LLM choke points (chat-model resolution, embedAll, query-embed
 * sites, rerank, transcription); it throws `CostCapExceededError` when the
 * kind's own cap OR the total cap is exhausted.
 *
 * Enforcement is approximate by design. Each process keeps a short-TTL
 * in-memory view of trailing-30d spend (one grouped query per refresh) and
 * `noteSpend` bumps it on every recorded call, so a burst trips the cap
 * within the TTL window — but a few calls may still land past the
 * boundary, and workers each hold their own view. Exactness at the
 * boundary is explicitly not a goal; the cap is a budget brake, not a
 * billing invariant.
 *
 * A cap counts only spend in its own currency — Ladan never sums across
 * currencies. Unpriced calls (NULL cost) never count toward any cap.
 *
 * Failure mode: fail-OPEN, symmetric with `recordLlmUsage`. A broken cap
 * check must never take down retrieval.
 *
 * Pure evaluation logic (types, `evaluateCaps`, the error class) lives in
 * `cost-caps-core.ts` so the no-DB unit lane can test it; this module adds
 * the DB-backed cache and guard.
 */
import { and, gte, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { costCap, usageEvent } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import {
  CostCapExceededError,
  evaluateCaps,
  featureKeyForScope,
  sumFeatureSpend,
  sumSpend,
  type CapStatus,
  type CostCapRow,
  type FeatureSpendBucket,
  type SpendBucket,
} from "./cost-caps-core";
import { featureForPhase, type FeatureKey } from "./features";
import { ROLLING_30 } from "./period";
import { totalUsageCostSummary } from "./summary";
import type { CallPhase, ModelKind } from "./types";

export {
  CAP_SCOPE_ORDER,
  CostCapExceededError,
  evaluateCaps,
  featureKeyForScope,
  FEATURE_CAP_SCOPES,
  type CapScope,
  type CapStatus,
  type CostCapRow,
  type FeatureSpendBucket,
  type SpendBucket,
} from "./cost-caps-core";

const log = logger.child({ component: "cost-caps" });

const WINDOW_DAYS = 30;
const CACHE_TTL_MS = 30_000;

type CapCache = {
  loadedAt: number;
  caps: CostCapRow[];
  spend: SpendBucket[];
  /** Per-feature spend — only populated when a `feature:*` cap is enabled. */
  featureSpend: FeatureSpendBucket[];
};

let cache: CapCache | null = null;
let refreshPromise: Promise<CapCache> | null = null;

/**
 * Pre-flight guard. Throws `CostCapExceededError` when the kind's own cap
 * or the `total` cap is exhausted; resolves (cheaply, off the cached view)
 * otherwise. Fail-open: internal errors log and allow the call.
 */
export async function assertCostCapAllows(kind: ModelKind): Promise<void> {
  let snapshot: CapCache;
  try {
    snapshot = await loadCache();
  } catch (err) {
    log.error(
      { err: err instanceof Error ? err.message : String(err), kind },
      "cost-cap check failed — allowing the call (fail-open)",
    );
    return;
  }

  // Kind-specific cap first (more actionable error), then total.
  const relevant = snapshot.caps.filter(
    (cap) => cap.enabled && (cap.scope === kind || cap.scope === "total"),
  );
  relevant.sort((a) => (a.scope === "total" ? 1 : -1));

  for (const cap of relevant) {
    const spend = sumSpend(snapshot.spend, cap.scope === "total" ? null : kind, cap.currency);
    if (spend >= cap.amount) {
      throw new CostCapExceededError({
        scope: cap.scope,
        capAmount: cap.amount,
        currency: cap.currency,
        spend,
      });
    }
  }
}

/**
 * Pre-flight guard for an optional feature (helper / insights / groundedness /
 * playground). Throws `CostCapExceededError` when the feature's own cap or the
 * `total` cap is exhausted. Fail-open on internal errors, symmetric with
 * {@link assertCostCapAllows}.
 */
export async function assertFeatureCapAllows(feature: FeatureKey): Promise<void> {
  let snapshot: CapCache;
  try {
    snapshot = await loadCache();
  } catch (err) {
    log.error(
      { err: err instanceof Error ? err.message : String(err), feature },
      "feature cost-cap check failed — allowing the call (fail-open)",
    );
    return;
  }

  for (const cap of snapshot.caps) {
    if (!cap.enabled) continue;
    if (featureKeyForScope(cap.scope) === feature) {
      const spend = sumFeatureSpend(snapshot.featureSpend, feature, cap.currency);
      if (spend >= cap.amount) {
        throw new CostCapExceededError({
          scope: cap.scope,
          capAmount: cap.amount,
          currency: cap.currency,
          spend,
        });
      }
    } else if (cap.scope === "total") {
      const spend = sumSpend(snapshot.spend, null, cap.currency);
      if (spend >= cap.amount) {
        throw new CostCapExceededError({
          scope: cap.scope,
          capAmount: cap.amount,
          currency: cap.currency,
          spend,
        });
      }
    }
  }
}

/**
 * Fresh (uncached) cap statuses for the /usage page, the dashboard, and
 * the management MCP read op.
 */
export async function listCapStatuses(): Promise<CapStatus[]> {
  const [capRows, summary] = await Promise.all([
    db.select().from(costCap),
    // Caps are always a rolling 30-day window, independent of the operator's
    // chosen reporting period on /costs.
    totalUsageCostSummary(ROLLING_30),
  ]);
  const caps = capRows.map(toCapRow);
  // Only pay for the feature-spend rollup when a feature cap exists.
  const featureSpend = caps.some((c) => featureKeyForScope(c.scope) !== null)
    ? await loadFeatureSpend(WINDOW_DAYS)
    : [];
  return evaluateCaps(
    caps,
    summary.buckets.map((b) => ({
      modelKind: b.modelKind,
      currency: b.currency,
      costTotal: b.costTotal,
    })),
    summary.unpricedCalls,
    featureSpend,
  );
}

/** Drop the cached view so a cap edit takes effect immediately in-process. */
export function invalidateCostCapCache(): void {
  cache = null;
}

/**
 * Warm-cache increment, called by the usage recorder after every insert so
 * a high-volume batch trips its cap within the TTL window instead of one
 * refresh late. No-op when nothing is cached yet.
 */
export function noteSpend(
  kind: ModelKind,
  currency: string | null,
  costTotal: string | null,
  phase?: CallPhase,
): void {
  if (!cache || !currency || !costTotal) return;
  const amount = Number(costTotal);
  if (!Number.isFinite(amount) || amount <= 0) return;
  const bucket = cache.spend.find((b) => b.modelKind === kind && b.currency === currency);
  if (bucket) {
    bucket.costTotal += amount;
  } else {
    cache.spend.push({ modelKind: kind, currency, costTotal: amount });
  }

  // Bump the warm feature bucket too, so a feature cap trips within the TTL.
  // Only meaningful once the feature-spend view has been populated (i.e. a
  // feature cap is configured); otherwise the array stays empty and untouched.
  const feature = phase ? featureForPhase(phase) : null;
  if (feature && isFeatureKey(feature) && cache.featureSpend.length >= 0) {
    const fb = cache.featureSpend.find((b) => b.feature === feature && b.currency === currency);
    if (fb) {
      fb.costTotal += amount;
    } else if (cache.caps.some((c) => featureKeyForScope(c.scope) === feature && c.enabled)) {
      cache.featureSpend.push({ feature, currency, costTotal: amount });
    }
  }
}

function isFeatureKey(value: string): value is FeatureKey {
  return (
    value === "operator-assist" ||
    value === "insights" ||
    value === "groundedness" ||
    value === "playground"
  );
}

function toCapRow(row: typeof costCap.$inferSelect): CostCapRow {
  return {
    scope: row.scope,
    amount: Number(row.amount),
    currency: row.currency,
    enabled: row.enabled,
  };
}

async function loadCache(): Promise<CapCache> {
  if (cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) return cache;
  if (!refreshPromise) {
    refreshPromise = refresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

async function refresh(): Promise<CapCache> {
  const capRows = await db.select().from(costCap);
  const caps = capRows.map(toCapRow);

  // No caps configured → skip the spend query entirely; the guard's only
  // recurring cost is this tiny table read once per TTL.
  let spend: SpendBucket[] = [];
  if (caps.some((cap) => cap.enabled)) {
    const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const rows = await db
      .select({
        modelKind: usageEvent.modelKind,
        currency: usageEvent.costCurrency,
        costTotal: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
      })
      .from(usageEvent)
      .where(and(gte(usageEvent.ts, since), isNotNull(usageEvent.costCurrency)))
      .groupBy(usageEvent.modelKind, usageEvent.costCurrency);
    spend = rows
      .filter((r) => r.currency !== null)
      .map((r) => ({
        modelKind: r.modelKind as ModelKind,
        currency: r.currency as string,
        costTotal: r.costTotal,
      }));
  }

  // Per-feature spend is only needed when a feature cap is enabled (it costs an
  // extra phase-grouped query). Same lazy gate as the model-kind rollup above.
  const featureSpend = caps.some((c) => c.enabled && featureKeyForScope(c.scope) !== null)
    ? await loadFeatureSpend(WINDOW_DAYS)
    : [];

  const next: CapCache = { loadedAt: Date.now(), caps, spend, featureSpend };
  cache = next;
  return next;
}

/**
 * Trailing-window spend grouped by call phase, folded to the disableable
 * features. Shared by the cap guard's cache refresh and `listCapStatuses`.
 */
async function loadFeatureSpend(sinceDays: number): Promise<FeatureSpendBucket[]> {
  const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000);
  const rows = await db
    .select({
      phase: usageEvent.callPhase,
      currency: usageEvent.costCurrency,
      costTotal: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
    })
    .from(usageEvent)
    .where(and(gte(usageEvent.ts, since), isNotNull(usageEvent.costCurrency)))
    .groupBy(usageEvent.callPhase, usageEvent.costCurrency);

  const byKey = new Map<string, FeatureSpendBucket>();
  for (const r of rows) {
    if (!r.currency) continue;
    const feature = featureForPhase(r.phase);
    if (!feature || !isFeatureKey(feature)) continue;
    const key = `${feature}:${r.currency}`;
    const existing = byKey.get(key);
    if (existing) existing.costTotal += r.costTotal;
    else byKey.set(key, { feature, currency: r.currency, costTotal: r.costTotal });
  }
  return [...byKey.values()];
}
