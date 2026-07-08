import type { Metadata } from "next";
import type { ComponentType, ReactNode } from "react";
import { getFormatter, getNow, getTranslations } from "next-intl/server";
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  CircleDashed,
  Coins,
  Database,
  ExternalLink,
  Gauge,
  Globe,
  HardDrive,
  Library,
  LineChart,
  Minus,
  Plug,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  UserPlus,
} from "lucide-react";

import { Link } from "@/i18n/navigation";
import { listCollectionsWithStats, type CollectionWithStats } from "@/lib/providers/collections";
import { collectionHealthSummaries, loadHealthAggregates } from "@/lib/health/aggregates";
import { loadEmbedCostSeries, loadPagesIndexedSeries } from "@/lib/health/timeseries";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { listAllDataSources } from "@/lib/data-sources/data-sources";
import { loadSourceHealthOverview } from "@/lib/health/source-overview";
import { countBoundConnections } from "@/lib/grants/target-bindings";
import { countActiveApiKeys } from "@/lib/auth/api-keys";
import { listCompletionEndpoints } from "@/lib/completion-endpoints/store";
import { loadQueueHealth } from "@/lib/queue/health";
import { auditLogStats } from "@/lib/audit/queries";
import { langfuseExportStatus } from "@/lib/otel/langfuse-status";
import { authorize } from "@/lib/auth/authz";
import { loadStorageSummary } from "@/lib/storage-metrics/summary";
import { totalCostComparison, totalUsageCostSummary } from "@/lib/usage/summary";
import {
  comparisonBounds,
  DEFAULT_PERIOD,
  periodBounds,
  REPORTING_TIME_ZONE,
} from "@/lib/usage/period";
import { listCapStatuses, type CapStatus } from "@/lib/usage/cost-caps";
import type { ModelKind } from "@/lib/usage/types";
import { formatBytes, formatCost } from "@/lib/format";
import { CostAmounts } from "@/components/cost-amounts";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { StatusBadge } from "@/components/ui/status-badge";
import { KpiCell, KpiGrid, KPI_VALUE_CLASS } from "./_components/kpi-grid";
import { PipelineStrip } from "./_components/pipeline-strip";
import { GoalFunnelCta } from "./_components/goal-funnel/goal-funnel-cta";
import { Sparkline } from "./_components/sparkline";
import { QueueHealthPanel } from "./_components/queue-health-panel";
import { PiiPanel } from "./_components/pii-panels";
import { ProviderFaultPanel } from "./_components/provider-fault-panel";
import { listProviderFaultBanners } from "@/lib/providers/provider-faults";
import { countStaleBackfillRows } from "@/lib/pii/backfill";
import { countStaleMaskRows } from "@/lib/pii/remask";

export const dynamic = "force-dynamic";

type Trend = "up" | "down" | "flat";

const COST_KIND_ORDER: ModelKind[] = ["embedding", "completion", "transcription", "rerank"];

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Dashboard");
  return { title: t("metaTitle") };
}

export default async function DashboardPage() {
  const auth = await authorize();
  const [
    collections,
    sources,
    mcpServers,
    health,
    audit,
    pages,
    cost,
    boundConnections,
    completionEndpoints,
    activeGrantCount,
    sourceHealth,
    t,
    format,
    now,
  ] = await Promise.all([
    listCollectionsWithStats(),
    listAllDataSources(),
    listMcpServers(),
    loadHealthAggregates("24h"),
    auditLogStats(),
    loadPagesIndexedSeries("24h"),
    loadEmbedCostSeries("24h"),
    countBoundConnections(),
    listCompletionEndpoints(),
    countActiveApiKeys(),
    loadSourceHealthOverview(),
    getTranslations("Dashboard"),
    getFormatter(),
    getNow(),
  ]);
  // Pipeline strip: connected AI tools = integration connections hosting a
  // provisioned grant + published quickstart-chat endpoints.
  const connectedTools = boundConnections + completionEndpoints.length;
  const sourceProblems = sourceHealth.attention.length;
  const langfuse = langfuseExportStatus();

  // The full storage and cost breakdowns live on /usage (gated on `read`
  // Usage); only summarize them here for operators who can see that page.
  const canReadUsage = auth.ability.can("read", "Usage");
  const [storage, costs, costComparison, costCaps] = canReadUsage
    ? await Promise.all([
        loadStorageSummary(),
        totalUsageCostSummary(DEFAULT_PERIOD),
        totalCostComparison(DEFAULT_PERIOD),
        listCapStatuses(),
      ])
    : [null, null, null, null];

  // Processing health (per job-type queue counts + failed-job affected work).
  const canReadHealth = auth.ability.can("read", "Health");
  const queueHealth = canReadHealth ? await loadQueueHealth() : null;
  // Crawl-queue snapshot for the Systemstatus card's third row (null when the
  // operator can't read health — the row degrades away).
  const crawlQueue = queueHealth?.find((r) => r.name === "crawl") ?? null;
  const canManageHealth = auth.ability.can("manage", "Health");
  // Documents masked under an older PII_MASK_KINDS setting (0 = current).
  const staleMaskCount = canReadHealth ? await countStaleMaskRows() : null;
  // Documents the PII scan has never seen (pii_matches IS NULL).
  const staleBackfillCount = canReadHealth ? await countStaleBackfillRows() : null;
  // Embedding providers with a consecutive-fault streak (detection banner).
  const providerFaults = canReadHealth ? await listProviderFaultBanners() : [];

  const healthByCollection = await collectionHealthSummaries(collections.map((c) => c.id));
  const attentionCollections = collections
    .map((collection) => ({
      collection,
      attention: healthByCollection.get(collection.id)?.needAttention ?? 0,
    }))
    .filter((row) => row.attention > 0)
    .sort((a, b) => b.attention - a.attention)
    .slice(0, 4);

  const operatorCollections = collections.filter((c) => !c.externallyManaged);
  const totalContentItems = collections.reduce((sum, c) => sum + c.sourceCount + c.fileCount, 0);
  const webSources = sources.filter((s) => s.kind === "web").length;
  const pushSources = sources.filter((s) => s.kind === "push").length;
  const manualUploadSources = sources.filter((s) => s.kind === "manual_upload").length;
  const runsWithIssues = health.runsFailed + health.runsPartial;
  const terminalRuns = health.runsCompleted + runsWithIssues;
  const mostRecentCollection = mostRecentByCrawl(operatorCollections);

  const pagesPoints = pages.map((p) => p.pages);
  const costPoints = cost.map((p) => p.cost);

  // Current-calendar-month cost rollup. Every currency is first-class — amounts
  // are never converted or summed together, so a SEK+EUR deployment sees one
  // figure per currency on every line instead of a "dominant" headline.
  const costTotals = costs?.totalsByCurrency ?? [];
  // Dominant-currency delta vs the previous calendar month for the headline.
  const topCostDelta = costComparison?.[0] ?? null;
  // Which month the card covers, e.g. "Juni 2026".
  const costMonthName = (() => {
    const name = format.dateTime(periodBounds(DEFAULT_PERIOD).since, {
      month: "long",
      year: "numeric",
      timeZone: REPORTING_TIME_ZONE,
    });
    return name.charAt(0).toUpperCase() + name.slice(1);
  })();
  const costKindRows = costs
    ? COST_KIND_ORDER.map((kind) => ({
        kind,
        amounts: costs.buckets
          .filter((b) => b.modelKind === kind)
          .map((b) => ({ currency: b.currency, costTotal: b.costTotal }))
          .sort((a, b) => b.costTotal - a.costTotal),
      })).filter((row) => row.amounts.length > 0)
    : [];
  // Every configured cap enforces now (no enabled flag) — list them all.
  const enabledCaps = costCaps ?? [];
  const blockedCaps = enabledCaps.filter((cap) => cap.exceeded);

  // Status-board headline: lead with whether anything needs the operator's eyes.
  const attentionCount = attentionCollections.length;
  const bannerState: "attention" | "ok" | "idle" =
    attentionCount > 0 ? "attention" : terminalRuns > 0 ? "ok" : "idle";
  const banner = {
    attention: {
      Icon: AlertTriangle,
      tone: "text-warning",
      ring: "ring-warning/30 bg-warning-muted/30",
      title: t("banner.attentionTitle", { count: attentionCount }),
      detail: null as string | null,
    },
    ok: {
      Icon: CheckCircle2,
      tone: "text-success",
      ring: "ring-success/30 bg-success-muted/25",
      title: t("banner.allClear"),
      detail: t("banner.allClearDetail", { count: terminalRuns }),
    },
    idle: {
      Icon: CircleDashed,
      tone: "text-muted-foreground",
      ring: "",
      title: t("banner.idle"),
      detail: t("banner.idleDetail"),
    },
  }[bannerState];
  const BannerIcon = banner.Icon;

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t("header.title")}
        subtitle={t("header.subtitle")}
        action={<GoalFunnelCta variant="compact" />}
      />

      <PipelineStrip
        tools={connectedTools}
        spaces={operatorCollections.length}
        sources={sources.length}
        problems={sourceProblems}
      />

      <Card className={cn("flex flex-row flex-wrap items-center gap-3 px-5 py-4", banner.ring)}>
        <div className="flex items-center gap-3">
          <BannerIcon className={cn("size-5 shrink-0", banner.tone)} strokeWidth={1.75} />
          <div className="grid gap-0.5">
            <span className="text-foreground text-[14px] font-medium">{banner.title}</span>
            {banner.detail ? (
              <span className="text-muted-foreground text-[12px]">{banner.detail}</span>
            ) : null}
          </div>
        </div>
        {bannerState === "attention" ? (
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {attentionCollections.map(({ collection, attention }) => (
              <Link key={collection.id} href={`/collections/${collection.slug}`}>
                <Badge variant="warning" className="gap-1">
                  <AlertTriangle className="size-3" strokeWidth={1.75} />
                  <span className="max-w-[10rem] truncate">{collection.name}</span>
                  <span className="tabular-nums">{attention}</span>
                </Badge>
              </Link>
            ))}
            <Link
              href="/sources"
              className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-[12px] transition-colors"
            >
              {t("banner.attentionAction")}
              <ArrowRight className="size-3.5" strokeWidth={1.75} />
            </Link>
          </div>
        ) : null}
      </Card>

      {bannerState === "idle" && operatorCollections.length === 0 ? (
        <Card className="px-5 py-2">
          <GoalFunnelCta variant="hero" />
        </Card>
      ) : null}

      <KpiGrid>
        <KpiCell
          icon={<Library className="size-4" strokeWidth={1.5} />}
          label={t("metrics.collections")}
          value={
            <span className={KPI_VALUE_CLASS}>{format.number(operatorCollections.length)}</span>
          }
          sub={t("metrics.collectionsDetail", { count: totalContentItems })}
          href="/collections"
        />
        <KpiCell
          icon={<Globe className="size-4" strokeWidth={1.5} />}
          label={t("metrics.crawlSources")}
          value={<span className={KPI_VALUE_CLASS}>{format.number(sources.length)}</span>}
          sub={t("metrics.crawlSourcesDetail", {
            web: webSources,
            push: pushSources,
            manualUpload: manualUploadSources,
          })}
          href="/sources"
        />
        <KpiCell
          icon={<Gauge className="size-4" strokeWidth={1.5} />}
          label={t("metrics.successRate")}
          value={
            <div className="flex items-baseline gap-2">
              <span
                className={cn(
                  KPI_VALUE_CLASS,
                  terminalRuns === 0 ? "text-faint" : "text-foreground",
                )}
              >
                {terminalRuns > 0
                  ? format.number(health.runSuccessRate, {
                      style: "percent",
                      maximumFractionDigits: 0,
                    })
                  : "0"}
              </span>
              {terminalRuns === 0 ? (
                <span className="text-muted-foreground text-[11px]">
                  {t("metrics.successRateEmpty")}
                </span>
              ) : null}
            </div>
          }
          sub={t("metrics.successRateDetail", { count: terminalRuns })}
          href="/health"
        />
        <KpiCell
          icon={<Plug className="size-4" strokeWidth={1.5} />}
          label={t("metrics.deliveries")}
          value={<span className={KPI_VALUE_CLASS}>{format.number(activeGrantCount)}</span>}
          sub={t("metrics.deliveriesDetail", { endpoints: mcpServers.length })}
          href="/api-keys"
        />
      </KpiGrid>

      <section className="grid items-stretch gap-4 lg:grid-cols-2">
        <Card className="grid h-full content-start gap-4 p-5">
          <PanelHeading icon={Database} title={t("activity.title")} />
          {pagesPoints.length === 0 && costPoints.length === 0 ? (
            // No indexing happened in the window — one centered empty-state reads
            // as "quiet", not "broken" (vs. two stacked em-dashes). The real
            // values below (cache, last indexed) still render. Bare chart glyph
            // (no ring badge) per the design's `.metric-empty`, so EmptyState
            // (which always draws the circle) isn't a fit here.
            <div className="flex flex-col items-center gap-2 py-[26px] text-center">
              <LineChart className="text-faint size-[22px]" strokeWidth={1.8} aria-hidden />
              <p className="text-muted-foreground text-[13px]">{t("activity.empty")}</p>
              <span className="text-faint font-mono text-[11px]">{t("activity.emptySub")}</span>
            </div>
          ) : (
            <div className="grid gap-4">
              <FeaturedMetric
                label={t("activity.pagesPerHour")}
                value={
                  pagesPoints.length
                    ? format.number(health.pagesIndexedPerHour, { maximumFractionDigits: 1 })
                    : "—"
                }
                points={pagesPoints}
                trend={trendOf(pagesPoints)}
              />
              <FeaturedMetric
                label={t("activity.cost")}
                value={
                  health.embedCostCurrency
                    ? formatCost(health.embedCostTotal, health.embedCostCurrency, format)
                    : "—"
                }
                points={costPoints}
                trend={trendOf(costPoints)}
              />
            </div>
          )}
          {/* Hairline above + between the two rows, none below the last —
              the design's `.metricrow` pattern (folds the old Separator into
              the first row's top border). */}
          <div>
            <div className="border-border-soft flex items-end justify-between gap-3 border-y py-[14px]">
              <span className="text-muted-foreground text-[13px]">
                {t("activity.cacheHitRatio")}
              </span>
              <span className="text-foreground font-mono text-[14px] tabular-nums">
                {format.number(health.cacheHitRatio, {
                  style: "percent",
                  maximumFractionDigits: 0,
                })}
              </span>
            </div>
            <div className="flex items-end justify-between gap-3 py-[14px]">
              <span className="text-muted-foreground text-[13px]">{t("activity.lastIndexed")}</span>
              <span className="text-muted-foreground font-mono text-[13px]">
                {mostRecentCollection?.lastCrawlStartedAt
                  ? format.relativeTime(new Date(mostRecentCollection.lastCrawlStartedAt), now)
                  : "—"}
              </span>
            </div>
          </div>
        </Card>

        <Card className="grid h-full content-start gap-3 p-5">
          <PanelHeading icon={Activity} title={t("status.title")} />
          {/* Hairline between rows, none below the last (the design's
              `.statusrow` pattern). Rows stay clickable. */}
          <div className="divide-border-soft divide-y">
            <StatusRow
              label={t("status.auditLabel")}
              badge={<StatusBadge tone="positive">{t("status.active")}</StatusBadge>}
              detail={t("status.auditDetail", {
                count: audit.total,
                last: audit.lastTs
                  ? format.relativeTime(new Date(audit.lastTs), now)
                  : t("status.never"),
              })}
              href="/audit"
            />
            <StatusRow
              label={t("status.tracingLabel")}
              badge={
                <StatusBadge
                  tone={langfuse.enabled ? "positive" : "neutral"}
                  // The design's "off" tag is a bare neutral pill — no dot.
                  indicator={langfuse.enabled ? "dot" : "none"}
                >
                  {langfuse.enabled ? t("status.connected") : t("status.off")}
                </StatusBadge>
              }
              detail={
                langfuse.enabled
                  ? t("status.tracingOn", { env: langfuse.environment })
                  : t("status.tracingOff")
              }
              externalHref={langfuse.enabled ? (langfuse.host ?? undefined) : undefined}
            />
            {crawlQueue ? (
              <StatusRow
                label={t("status.crawlLabel")}
                badge={
                  crawlQueue.failed > 0 ? (
                    <StatusBadge tone="negative">
                      {t("status.crawlFailed", { count: crawlQueue.failed })}
                    </StatusBadge>
                  ) : crawlQueue.active + crawlQueue.waiting + crawlQueue.delayed > 0 ? (
                    <StatusBadge tone="positive">{t("status.crawlActive")}</StatusBadge>
                  ) : (
                    <StatusBadge tone="neutral" indicator="none">
                      {t("status.crawlIdle")}
                    </StatusBadge>
                  )
                }
                detail={t("status.crawlDetail", {
                  active: crawlQueue.active,
                  waiting: crawlQueue.waiting,
                  delayed: crawlQueue.delayed,
                })}
                href="/crawls"
              />
            ) : null}
          </div>
        </Card>
      </section>

      <ProviderFaultPanel banners={providerFaults} />

      {queueHealth ? <QueueHealthPanel rows={queueHealth} canManage={canManageHealth} /> : null}

      {staleMaskCount !== null && staleBackfillCount !== null ? (
        <PiiPanel
          maskStaleCount={staleMaskCount}
          scanStaleCount={staleBackfillCount}
          canManage={canManageHealth}
        />
      ) : null}

      {costs ? (
        <Card className="grid gap-4 p-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <PanelHeading icon={Coins} title={t("costs.title")} />
              <span className="text-muted-foreground text-[12px]">{costMonthName}</span>
              {blockedCaps.length > 0 ? (
                <Link href="/costs">
                  <Badge variant="destructive" className="gap-1">
                    <AlertTriangle className="size-3" strokeWidth={1.75} />
                    {t("costs.blocked")}
                  </Badge>
                </Link>
              ) : null}
            </div>
            <Link
              href="/costs"
              className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-[12px] transition-colors"
            >
              {t("costs.viewDetails")}
              <ArrowRight className="size-3.5" strokeWidth={1.75} />
            </Link>
          </div>
          {costTotals.length > 0 ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
                <FeaturedMetric
                  label={t("costs.total")}
                  value={<CostAmounts amounts={costTotals} formatter={format} />}
                  points={[]}
                  trend="flat"
                  align="start"
                  sub={
                    topCostDelta && topCostDelta.deltaPct !== null ? (
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 text-[11px] tabular-nums",
                          topCostDelta.deltaPct >= 0 ? "text-warning" : "text-success",
                        )}
                      >
                        {topCostDelta.deltaPct >= 0 ? (
                          <ArrowUpRight className="size-3" strokeWidth={2} aria-hidden />
                        ) : (
                          <ArrowDownRight className="size-3" strokeWidth={2} aria-hidden />
                        )}
                        {t("costs.delta", {
                          pct: format.number(topCostDelta.deltaPct, {
                            style: "percent",
                            signDisplay: "exceptZero",
                            maximumFractionDigits: 0,
                          }),
                          prev: format.dateTime(comparisonBounds(DEFAULT_PERIOD).since, {
                            month: "long",
                            timeZone: REPORTING_TIME_ZONE,
                          }),
                        })}
                      </span>
                    ) : null
                  }
                />
                {costKindRows.map((row) => (
                  <FeaturedMetric
                    key={row.kind}
                    label={t(`costs.kind.${row.kind}`)}
                    value={<CostAmounts amounts={row.amounts} formatter={format} />}
                    points={[]}
                    trend="flat"
                    align="start"
                  />
                ))}
              </div>
              {costs.unpricedCalls > 0 || enabledCaps.length > 0 ? (
                <>
                  <Separator />
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
                    {enabledCaps.map((cap) => (
                      <span
                        key={`${cap.scope}:${cap.currency}`}
                        className={cn(
                          "inline-flex items-center gap-1",
                          cap.exceeded
                            ? "text-destructive"
                            : cap.warning
                              ? "text-warning"
                              : "text-muted-foreground",
                        )}
                      >
                        {capScopeLabel(cap, t)} ({cap.currency}) ·{" "}
                        {t("costs.capUsed", {
                          pct: format.number(cap.ratio, {
                            style: "percent",
                            maximumFractionDigits: 0,
                          }),
                        })}
                      </span>
                    ))}
                    {costs.unpricedCalls > 0 ? (
                      <span className="text-muted-foreground">
                        {t("costs.unpriced", { count: costs.unpricedCalls })}
                      </span>
                    ) : null}
                  </div>
                </>
              ) : null}
            </>
          ) : (
            <p className="text-muted-foreground text-[12px]">
              {costs.unpricedCalls > 0
                ? t("costs.unpriced", { count: costs.unpricedCalls })
                : t("costs.empty")}
            </p>
          )}
        </Card>
      ) : null}

      {storage ? (
        <Card className="grid gap-4 p-5">
          <div className="flex items-center justify-between gap-3">
            <PanelHeading icon={HardDrive} title={t("storage.title")} />
            <Link
              href="/usage"
              className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-[12px] transition-colors"
            >
              {t("storage.viewDetails")}
              <ArrowRight className="size-3.5" strokeWidth={1.75} />
            </Link>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <FeaturedMetric
              label={t("storage.totalUsed")}
              value={formatBytes(storage.totalBytes)}
              points={storage.trend}
              trend={trendOf(storage.trend)}
            />
            <FeaturedMetric
              label={t("storage.database")}
              value={formatBytes(storage.dbBytes)}
              points={[]}
              trend="flat"
            />
            <FeaturedMetric
              label={t("storage.fileStorage")}
              value={formatBytes(storage.fileBytes)}
              points={[]}
              trend="flat"
            />
            <FeaturedMetric
              label={t("storage.files")}
              value={format.number(storage.fileCount)}
              points={[]}
              trend="flat"
            />
          </div>
          {storage.growth.pctUsed !== null || storage.heapHitRatio !== null ? (
            <>
              <Separator />
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
                {storage.growth.pctUsed !== null ? (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1",
                      storage.growth.pctUsed >= 0.9 ||
                        (storage.growth.daysToFull !== null && storage.growth.daysToFull < 14)
                        ? "text-destructive"
                        : storage.growth.pctUsed >= 0.75 ||
                            (storage.growth.daysToFull !== null && storage.growth.daysToFull < 30)
                          ? "text-warning"
                          : "text-muted-foreground",
                    )}
                  >
                    {t("storage.capacityUsed", {
                      pct: format.number(storage.growth.pctUsed, {
                        style: "percent",
                        maximumFractionDigits: 0,
                      }),
                    })}
                    {storage.growth.daysToFull !== null
                      ? ` · ${t("storage.daysToFull", { days: Math.round(storage.growth.daysToFull) })}`
                      : ""}
                  </span>
                ) : null}
                {storage.heapHitRatio !== null ? (
                  <span className="text-muted-foreground">
                    {t("storage.cacheHit", {
                      pct: format.number(storage.heapHitRatio, {
                        style: "percent",
                        maximumFractionDigits: 0,
                      }),
                    })}
                  </span>
                ) : null}
              </div>
            </>
          ) : null}
        </Card>
      ) : null}

      <Card className="flex flex-row flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
        <span className="text-muted-foreground text-[12px] font-medium">
          {t("shortcuts.title")}
        </span>
        <div className="flex flex-wrap gap-2">
          <ShortcutLink href="/collections" icon={Library} label={t("shortcuts.collections")} />
          <ShortcutLink href="/sources" icon={RefreshCw} label={t("shortcuts.crawls")} />
          <ShortcutLink href="/mcp-servers" icon={Plug} label={t("shortcuts.mcp")} />
          {auth.ability.can("manage", "ApiKey") ? (
            <ShortcutLink
              href="/api-keys?new=1"
              icon={UserPlus}
              label={t("shortcuts.connectIntegration")}
            />
          ) : null}
        </div>
      </Card>
    </div>
  );
}

/** One formatted amount per currency, joined — currencies are never summed. */

function capScopeLabel(cap: CapStatus, t: (key: string) => string): string {
  return cap.scope === "total" ? t("costs.total") : t(`costs.kind.${cap.scope}`);
}

function mostRecentByCrawl(collections: CollectionWithStats[]): CollectionWithStats | null {
  return collections.reduce<CollectionWithStats | null>((latest, collection) => {
    if (!collection.lastCrawlStartedAt) return latest;
    if (!latest?.lastCrawlStartedAt) return collection;
    return new Date(collection.lastCrawlStartedAt).getTime() >
      new Date(latest.lastCrawlStartedAt).getTime()
      ? collection
      : latest;
  }, null);
}

/** Trend of a numeric series: compares the latest bucket against the prior mean. */
function trendOf(points: number[]): Trend {
  if (points.length < 2) return "flat";
  const last = points[points.length - 1];
  if (last === undefined) return "flat";
  const prior = points.slice(0, -1);
  const avg = prior.reduce((sum, v) => sum + v, 0) / prior.length;
  if (avg === 0) return last > 0 ? "up" : "flat";
  if (last > avg * 1.05) return "up";
  if (last < avg * 0.95) return "down";
  return "flat";
}

function PanelHeading({
  icon: Icon,
  title,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  title: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <Icon className="text-muted-foreground size-4" strokeWidth={1.75} />
      <h2 className="text-foreground text-base font-medium tracking-[-0.01em]">{title}</h2>
    </div>
  );
}

function FeaturedMetric({
  label,
  value,
  points,
  trend,
  sub,
  align = "end",
}: {
  label: string;
  value: ReactNode;
  points: number[];
  trend: Trend;
  sub?: ReactNode;
  /** Vertical alignment within an equal-height grid row. "start" keeps labels
   *  aligned across columns when some tiles are taller (extra sub / currency). */
  align?: "start" | "end";
}) {
  return (
    <div
      className={cn("flex justify-between gap-3", align === "start" ? "items-start" : "items-end")}
    >
      <div className="grid gap-1">
        <span className="text-muted-foreground text-[12px]">{label}</span>
        <span className="text-foreground text-[22px] leading-6 font-semibold tracking-[-0.015em]">
          {value}
        </span>
        {sub ?? null}
      </div>
      {points.length >= 2 ? (
        <div className="flex items-center gap-1.5">
          <Sparkline points={points} ariaLabel={label} />
          <TrendIcon dir={trend} />
        </div>
      ) : null}
    </div>
  );
}

function TrendIcon({ dir }: { dir: Trend }) {
  const Icon = dir === "up" ? TrendingUp : dir === "down" ? TrendingDown : Minus;
  return <Icon className="text-muted-foreground size-3.5 shrink-0" strokeWidth={1.75} />;
}

function ShortcutLink({
  href,
  icon: Icon,
  label,
}: {
  href: string;
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  label: string;
}) {
  return (
    <Button
      variant="outline"
      size="sm"
      className="justify-start"
      nativeButton={false}
      render={<Link href={href} />}
    >
      <Icon />
      {label}
    </Button>
  );
}

function StatusRow({
  label,
  badge,
  detail,
  href,
  externalHref,
}: {
  label: string;
  badge: ReactNode;
  detail: string;
  href?: string;
  externalHref?: string;
}) {
  const TrailingIcon = externalHref ? ExternalLink : href ? ArrowRight : null;
  const body = (
    <div className="flex items-center justify-between gap-3">
      <div className="grid min-w-0 gap-0.5">
        <span className="text-foreground text-[13px] font-medium">{label}</span>
        <span className="text-muted-foreground truncate text-[11px]">{detail}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {badge}
        {TrailingIcon ? (
          <TrailingIcon className="text-muted-foreground size-3.5" strokeWidth={1.75} />
        ) : null}
      </div>
    </div>
  );
  const cls = "hover:bg-surface-2 -mx-2 block rounded-md px-2 py-[11px] transition-colors";
  if (href)
    return (
      <Link href={href} className={cls}>
        {body}
      </Link>
    );
  if (externalHref)
    return (
      <a href={externalHref} target="_blank" rel="noopener noreferrer" className={cls}>
        {body}
      </a>
    );
  return <div className="px-2 py-1.5">{body}</div>;
}
