/**
 * Fact gathering for Morgonbriefen — one parallel pass over the existing
 * loaders, folded into the `BriefFacts` shape `resolveBriefMode` /
 * `composeBrief` consume. RBAC decides per facet: a facet the ability can't
 * read is `null` (composition omits it), never a fabricated "healthy".
 */
import { inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { crawlRun } from "@/lib/db/schema";
import type { AppAbility } from "@/lib/auth/rbac";
import { loadInstanceChainState } from "@/lib/chain/chain-state";
import { loadSourceHealthOverview } from "@/lib/health/source-overview";
import { listCollections } from "@/lib/providers/collections";
import { listAllIntegrationConnections } from "@/lib/integrations/registry";
import { loadQueueHealth } from "@/lib/queue/health";
import { listProviderFaultBanners } from "@/lib/providers/provider-faults";
import { listCapStatuses } from "@/lib/usage/cost-caps";
import { totalUsageCostSummary } from "@/lib/usage/summary";
import { DEFAULT_PERIOD, dayStart, reportingDay } from "@/lib/usage/period";
import { isQueryTrackingEnabled } from "@/lib/analytics/query-tracking";
import { queryWindowStats, topQuestions } from "@/lib/analytics/query-signal";
import { listGapClusters } from "@/lib/analytics/gap-clusters";
import type { BriefFacts } from "./types";

const DAY_MS = 86_400_000;
const MAX_WINDOW_DAYS = 7;
const AFFECTED_CAP = 3;

export async function loadBriefFacts(
  ability: AppAbility,
  opts: {
    prevVisitAt: Date | null;
    now?: Date;
    /**
     * Aggregate service lifecycle counts, passed by the Översikt page which
     * already assembled the command view — never re-loaded here (a per-service
     * overview resolves delivery statuses with drift checks; loading it twice
     * per render would double the page's heaviest work).
     */
    services?: BriefFacts["services"];
  } = { prevVisitAt: null },
): Promise<BriefFacts> {
  const now = opts.now ?? new Date();
  const canHealth = ability.can("read", "Health");
  const canUsage = ability.can("read", "Usage");
  const canInsights = ability.can("read", "Insights");

  // The window the query facts cover: since the previous visit's day, capped.
  const windowDays = windowDaysFor(now, opts.prevVisitAt);
  const windowSince = new Date(dayStart(now).getTime() - (windowDays - 1) * DAY_MS);

  const [
    sourceHealth,
    collections,
    trackingEnabled,
    indexing,
    integrations,
    queueRows,
    faults,
    caps,
    cost,
    windowStats,
    top,
    gapRows,
  ] = await Promise.all([
    loadSourceHealthOverview(),
    listCollections(),
    isQueryTrackingEnabled(),
    loadIndexingAggregate(),
    listAllIntegrationConnections(),
    canHealth ? loadQueueHealth() : null,
    canHealth ? listProviderFaultBanners() : null,
    canUsage ? listCapStatuses() : null,
    canUsage ? totalUsageCostSummary(DEFAULT_PERIOD) : null,
    canInsights ? queryWindowStats(windowSince) : null,
    canInsights ? topQuestions(7) : null,
    canInsights ? listGapClusters({ status: "open" }) : null,
  ]);

  const chain = await loadInstanceChainState({ sourceHealth });

  // The space the brief narrates: prefer the one indexing right now.
  const operator = collections.filter((c) => !c.externallyManaged);
  const indexingEntry = sourceHealth.all.find(
    (e) => e.status === "running" || e.status === "queued",
  );
  const bySlug = new Map(operator.map((c) => [c.slug, c]));
  const narrated =
    (indexingEntry ? bySlug.get(indexingEntry.collectionSlug) : undefined) ??
    [...operator].sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt))[0];

  // Receipts: the most recently succeeded source.
  const lastSuccessEntry = [...sourceHealth.all]
    .filter((e) => e.lastSuccessAt !== null)
    .sort((a, b) => Date.parse(b.lastSuccessAt!) - Date.parse(a.lastSuccessAt!))[0];

  const queues = queueRows
    ? {
        failed: queueRows.reduce((n, q) => n + q.failed, 0),
        delayed: queueRows.reduce((n, q) => n + q.delayed, 0),
        retryQueues: queueRows.filter((q) => q.failed > 0 || q.delayed > 0).map((q) => q.name),
        affected: [...new Set(queueRows.flatMap((q) => q.affected))].slice(0, AFFECTED_CAP),
      }
    : null;

  return {
    can: {
      manageHealth: ability.can("manage", "Health"),
      manageApiKey: ability.can("manage", "ApiKey"),
      // Instance settings (the tracking toggle) ride the admin McpServer gate.
      manageSettings: ability.can("manage", "McpServer"),
    },
    day: reportingDay(now),
    now,
    prevVisitAt: opts.prevVisitAt,
    trackingEnabled,
    chain,
    space: narrated
      ? { slug: narrated.slug, name: narrated.name, createdAt: new Date(narrated.createdAt) }
      : null,
    indexing: indexing
      ? {
          ...indexing,
          sourceTitle: indexingEntry?.title ?? indexing.sourceTitle,
          sourceHref: indexingEntry?.href ?? null,
        }
      : null,
    lastSuccess: lastSuccessEntry
      ? {
          title: lastSuccessEntry.title,
          href: lastSuccessEntry.href,
          at: new Date(lastSuccessEntry.lastSuccessAt!),
        }
      : null,
    sourceFailures: sourceHealth.counts.failed,
    // The first configured integration in registry order names the tool.
    toolLabel:
      integrations.find(({ connections }) => connections.length > 0)?.integration.vendorLabel ??
      null,
    services: opts.services ?? null,
    queues,
    providerFaults: faults ? faults.length : null,
    caps: caps
      ? {
          exceeded: caps.filter((c) => c.exceeded).length,
          warning: caps.filter((c) => c.warning).length,
        }
      : null,
    cost: cost ? { totals: cost.totalsByCurrency } : null,
    queries:
      windowStats && top
        ? { windowDays, total: windowStats.total, weak: windowStats.weak, top }
        : null,
    gaps: gapRows
      ? gapRows.map((g) => ({
          id: g.id,
          theme: g.themeLabel,
          suggestedAction: g.suggestedAction || null,
          queryCount: g.queryCount,
        }))
      : null,
  };
}

/** Days the brief's query window covers: gap since the previous visit, 1–7. */
export function windowDaysFor(now: Date, prevVisitAt: Date | null): number {
  if (!prevVisitAt) return 1;
  const days = Math.round((dayStart(now).getTime() - dayStart(prevVisitAt).getTime()) / DAY_MS);
  return Math.min(Math.max(days, 1), MAX_WINDOW_DAYS);
}

export type IndexingAggregate = {
  active: boolean;
  pagesDone: number;
  pagesTotal: number | null;
  sourceTitle: string | null;
};

/**
 * Progress over ALL queued/running crawl runs ("137 av ~210 sidor"). Shared by
 * the facts loader and mode 02's poll action so the two can never disagree.
 * `pagesTotal` collapses to null when any active run lacks an estimate.
 */
export async function loadIndexingAggregate(): Promise<IndexingAggregate | null> {
  const rows = await db
    .select({
      pagesDone: sql<number>`COALESCE(SUM(${crawlRun.pagesCount}), 0)::int`,
      runs: sql<number>`count(*)::int`,
      withEstimate: sql<number>`(count(*) FILTER (WHERE ${crawlRun.pagesToCrawl} IS NOT NULL))::int`,
      pagesTotal: sql<number>`COALESCE(SUM(${crawlRun.pagesToCrawl}), 0)::int`,
    })
    .from(crawlRun)
    .where(inArray(crawlRun.status, ["queued", "running"]));
  const agg = rows[0];
  if (!agg || agg.runs === 0) return null;
  return {
    active: true,
    pagesDone: agg.pagesDone,
    pagesTotal: agg.withEstimate === agg.runs ? agg.pagesTotal : null,
    sourceTitle: null,
  };
}
