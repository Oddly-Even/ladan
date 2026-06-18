import { getFormatter, getNow, getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import { formatCost } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { SourceStats } from "@/lib/sources/crawl-sources";
import { StatStrip, StatTile } from "../../_components/stat-strip";

/**
 * Stat tiles at the top of the Source detail page. Bare numbers with
 * one line of context underneath — designed to read at a glance, not as a
 * dashboard.
 */
export async function SourceStatsTiles({
  stats,
  collectionsCount,
  crawlType,
}: {
  stats: SourceStats;
  collectionsCount: number;
  crawlType?: string;
}) {
  const [t, format, now] = await Promise.all([
    getTranslations("Sources.stats"),
    getFormatter(),
    getNow(),
  ]);

  // An aborted/failed last run reads in destructive red across value + subtext,
  // matching the run pill and the banner above.
  const lastRunAborted =
    stats.lastRun?.status === "cancelled" || stats.lastRun?.status === "failed";
  const lastRunSubtitle = stats.lastRun ? (
    <span
      className={cn("text-[11px]", lastRunAborted ? "text-destructive" : "text-muted-foreground")}
    >
      {stats.lastRun.startedAt
        ? format.relativeTime(new Date(stats.lastRun.startedAt), now)
        : t("queued")}
    </span>
  ) : (
    <span className="text-muted-foreground text-[11px]">{t("noRunsYet")}</span>
  );

  // A source linked to >1 collection holds each page once per collection, so
  // the raw linkage count exceeds the unique-URL count. Surface both honestly.
  const hasFanOut = stats.pageLinkages > stats.totalPagesIndexed;

  const costValue = stats.embedCostCurrency
    ? formatCost(stats.embedCost30d, stats.embedCostCurrency, format)
    : "—";
  const isRunning = stats.lastRun?.status === "running";
  const fetchableSitemapUrls = stats.sitemapDisposition?.html ?? stats.sitemapUrlCount;
  const costSubtitle =
    stats.embedCostCurrency && stats.embedCostLastRun !== null ? (
      <span className="text-muted-foreground text-[11px]">
        {t(isRunning ? "embedCostCurrent" : "embedCostLast", {
          amount: formatCost(stats.embedCostLastRun, stats.embedCostCurrency, format),
        })}
      </span>
    ) : (
      <span className="text-muted-foreground text-[11px]">{t("embedCostNone")}</span>
    );

  return (
    <StatStrip cols={5} className="mb-6">
      <StatTile
        label={crawlType === "feed" ? t("entriesIndexed") : t("pagesIndexed")}
        value={
          hasFanOut ? (
            <span className="inline-flex items-baseline gap-1.5">
              {format.number(stats.totalPagesIndexed)}
              <span className="text-muted-foreground text-[13px] font-normal">{t("unique")}</span>
            </span>
          ) : (
            format.number(stats.totalPagesIndexed)
          )
        }
      >
        <span className="text-muted-foreground text-[11px]">
          {hasFanOut
            ? t("linkagesAcrossCollections", {
                linkages: format.number(stats.pageLinkages),
                count: collectionsCount,
              })
            : stats.sitemapUrlCount != null
              ? t(stats.sitemapDisposition ? "ofFetchableSitemapTotal" : "ofSitemapTotal", {
                  total: format.number(fetchableSitemapUrls ?? stats.sitemapUrlCount),
                })
              : t("acrossAllRuns")}
        </span>
      </StatTile>
      <StatTile label={t("lastRun")} value={renderLastRun(stats, t)}>
        {lastRunSubtitle}
      </StatTile>
      <StatTile label={t("runsTotal")} value={format.number(stats.runsTotal)}>
        {stats.runsFailed > 0 ? (
          <Badge variant="destructive" className="text-[10px]">
            {t("runsFailed", { count: stats.runsFailed })}
          </Badge>
        ) : (
          <span className="text-muted-foreground text-[11px]">
            {stats.runsTotal === 0 ? "—" : t("allHealthy")}
          </span>
        )}
      </StatTile>
      <StatTile label={t("collections")} value={format.number(collectionsCount)}>
        {collectionsCount === 0 ? (
          <Badge variant="warning" className="text-[10px]">
            {t("collectionsNone")}
          </Badge>
        ) : (
          <span className="text-muted-foreground text-[11px]">{t("collectionsShared")}</span>
        )}
      </StatTile>
      <StatTile label={t("embedCost")} value={costValue}>
        {costSubtitle}
      </StatTile>
    </StatStrip>
  );
}

function renderLastRun(stats: SourceStats, t: (key: string) => string): React.ReactNode {
  if (!stats.lastRun) return "—";
  const { status } = stats.lastRun;
  const label = status === "completed" ? t("statusOk") : statusLabel(status, t);
  const aborted = status === "failed" || status === "cancelled";
  return (
    <span className={cn("inline-flex items-center gap-2", aborted && "text-destructive")}>
      <span aria-hidden className={cn("size-2 rounded-full", statusDotClass(status))} />
      <span className="text-[18px] font-medium tracking-[-0.01em]">{label}</span>
    </span>
  );
}

function statusLabel(status: string, t: (key: string) => string): string {
  switch (status) {
    case "completed":
      return t("statusCompleted");
    case "running":
      return t("statusRunning");
    case "queued":
      return t("statusQueued");
    case "failed":
      return t("statusFailed");
    case "cancelled":
      return t("statusCancelled");
    default:
      return status;
  }
}

function statusDotClass(status: string): string {
  switch (status) {
    case "completed":
      return "bg-success";
    case "running":
      return "bg-brand";
    case "queued":
      return "bg-muted-foreground/50";
    case "cancelled":
    case "failed":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/40";
  }
}
