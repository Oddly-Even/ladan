/**
 * Read-side aggregates over `usage_event`. Always groups by `cost_currency`
 * so SEK and USD rows stay distinct — Ladan never sums across currencies.
 *
 * Used by the operator detail pages (`/collections/[slug]`,
 * `/mcp-servers/[slug]`) to surface a small "Usage (last 30 days)"
 * section directly next to the entity. Heavier reporting belongs in
 * Phase 2's Grafana panels — these helpers cover the in-app need.
 */
import { and, eq, gte, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { usageEvent } from "@/lib/db/schema";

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
  whereColumn: typeof usageEvent.collectionId | typeof usageEvent.mcpServerId,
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
