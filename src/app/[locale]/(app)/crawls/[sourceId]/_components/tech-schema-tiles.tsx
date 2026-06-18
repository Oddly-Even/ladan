import { getFormatter, getNow, getTranslations } from "next-intl/server";
import { Bot, Clock, ScanEye, Sparkles } from "lucide-react";
import type { RobotsSnapshot } from "@oddly-even/kravla";

import { Card } from "@/components/ui/card";
import type { SourceEmbeddingModel, SourceStats } from "@/lib/sources/crawl-sources";
import { CrawlDiagnosticsCard, hasCrawlDiagnostics } from "./crawl-diagnostics";
import { RobotsSyncButton } from "./robots-sync-button";
import { SourceTabLink } from "./source-detail-tabs";

type Props = {
  sourceId: string;
  stats: SourceStats;
  robots: RobotsSnapshot | null;
  showRobots: boolean;
  configuredDelaySeconds: number | null;
  embeddingModels: SourceEmbeddingModel[];
  refreshIntervalMinutes: number;
  autoRefresh: boolean;
  nextRefreshAt: Date | string | null;
  paused: boolean;
  crawlType: string;
  crawlScope: "depth_limited" | "path_prefix";
  depth: number;
  excludeUrlPatterns: string[];
  indexLinkedFiles: boolean;
  indexLinkedDatasets: boolean;
  skippedByRobotsLastRun: number | null;
  datasetsSkippedLastRun: number | null;
};

/**
 * The "Teknik & schema" block on the Översikt tab: four summary tiles
 * (robots.txt · embedding-modell · schema · omfång), each with one stat and an
 * inline affordance (Synka / Ändra). The richer sitemap-disposition breakdown
 * lives in a collapsible below so no diagnostics are lost.
 */
export async function TechSchemaTiles(props: Props) {
  const [t, format, now] = await Promise.all([
    getTranslations("Sources.detail.tech"),
    getFormatter(),
    getNow(),
  ]);

  const model = props.embeddingModels[0] ?? null;
  const extraModels = Math.max(props.embeddingModels.length - 1, 0);

  const robotsValue = props.robots
    ? props.robots.crawlDelaySeconds != null
      ? t("robotsValue", {
          seconds: props.robots.crawlDelaySeconds,
          sitemaps: props.robots.declaredSitemaps.length,
        })
      : t("robotsValueNoDelay", { sitemaps: props.robots.declaredSitemaps.length })
    : t("robotsNever");
  const robotsSub = props.robots
    ? t("robotsFetched", { when: format.relativeTime(new Date(props.robots.fetchedAt), now) })
    : t("robotsNeverSub");

  const scheduleValue = props.autoRefresh
    ? cadenceLabel(props.refreshIntervalMinutes, t)
    : t("scheduleManual");
  const scheduleSub = props.paused
    ? t("schedulePaused")
    : props.autoRefresh && props.nextRefreshAt
      ? t("scheduleNext", { when: format.relativeTime(new Date(props.nextRefreshAt), now) })
      : t("scheduleManualSub");

  const scopeValue = scopeLabel(props.crawlType, props.crawlScope, props.depth, t);
  const scopeSub = t("excludedPatterns", { count: props.excludeUrlPatterns.length });

  const detailsVisible = hasCrawlDiagnostics(props.stats, {
    indexLinkedDatasets: props.indexLinkedDatasets,
    datasetsSkippedLastRun: props.datasetsSkippedLastRun,
  });

  return (
    <section className="mb-6 grid gap-3">
      <h2 className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
        {t("heading")}
      </h2>
      <Card className="overflow-hidden p-0">
        <div className="bg-border grid gap-px sm:grid-cols-2">
          {props.showRobots ? (
            <TechTile
              icon={<Bot className="size-4" aria-hidden />}
              label={t("robotsLabel")}
              value={robotsValue}
              sub={robotsSub}
              action={<RobotsSyncButton sourceId={props.sourceId} />}
            />
          ) : null}
          <TechTile
            icon={<Sparkles className="size-4" aria-hidden />}
            label={t("embeddingLabel")}
            value={model ? model.name : t("embeddingNone")}
            sub={
              model
                ? extraModels > 0
                  ? t("embeddingDimsPlus", { dims: model.dim, count: extraModels })
                  : t("embeddingDims", { dims: model.dim })
                : t("embeddingNoneSub")
            }
          />
          <TechTile
            icon={<Clock className="size-4" aria-hidden />}
            label={t("scheduleLabel")}
            value={scheduleValue}
            sub={scheduleSub}
            action={<SourceTabLink tab="settings">{t("edit")}</SourceTabLink>}
          />
          <TechTile
            icon={<ScanEye className="size-4" aria-hidden />}
            label={t("scopeLabel")}
            value={scopeValue}
            sub={scopeSub}
            action={<SourceTabLink tab="settings">{t("edit")}</SourceTabLink>}
          />
        </div>
      </Card>

      {detailsVisible ? (
        <details className="group">
          <summary className="text-muted-foreground hover:text-foreground inline-flex cursor-pointer list-none items-center gap-1.5 text-[12px] font-medium transition-colors select-none">
            <span className="inline-block transition-transform group-open:rotate-90" aria-hidden>
              ▸
            </span>
            {t("showDetails")}
          </summary>
          <div className="mt-3">
            <CrawlDiagnosticsCard
              sourceId={props.sourceId}
              stats={props.stats}
              indexLinkedFiles={props.indexLinkedFiles}
              indexLinkedDatasets={props.indexLinkedDatasets}
              robots={props.robots}
              configuredDelaySeconds={props.configuredDelaySeconds}
              skippedByRobotsLastRun={props.skippedByRobotsLastRun}
              datasetsSkippedLastRun={props.datasetsSkippedLastRun}
              showRobots={false}
            />
          </div>
        </details>
      ) : null}
    </section>
  );
}

function TechTile({
  icon,
  label,
  value,
  sub,
  action,
}: {
  icon: React.ReactNode;
  label: string;
  value: React.ReactNode;
  sub: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="bg-card flex items-start gap-3 px-4 py-3.5">
      <div className="bg-surface-2 text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-lg">
        {icon}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground text-[11px] tracking-wide uppercase">{label}</span>
          {action ? <span className="shrink-0">{action}</span> : null}
        </div>
        <div className="text-foreground mt-0.5 truncate text-[14px] font-medium">{value}</div>
        <div className="text-muted-foreground truncate text-[12px]">{sub}</div>
      </div>
    </div>
  );
}

/** "Varje dygn" / "Var 6:e timme" style cadence from a minute interval. */
function cadenceLabel(
  minutes: number,
  t: (key: string, values?: Record<string, number>) => string,
) {
  if (minutes % 1440 === 0) return t("scheduleEveryDays", { days: minutes / 1440 });
  if (minutes % 60 === 0) return t("scheduleEveryHours", { hours: minutes / 60 });
  return t("scheduleEveryMinutes", { minutes });
}

function scopeLabel(
  crawlType: string,
  crawlScope: "depth_limited" | "path_prefix",
  depth: number,
  t: (key: string, values?: Record<string, number>) => string,
): string {
  const method =
    crawlType === "crawl"
      ? t("methodCrawl")
      : crawlType === "sitemap"
        ? t("methodSitemap")
        : crawlType === "feed"
          ? t("methodFeed")
          : crawlType === "open_eplatform"
            ? t("methodEplatform")
            : t("methodDcat");
  if (crawlType !== "crawl") return method;
  const scope = crawlScope === "path_prefix" ? t("scopePathPrefix") : t("scopeDepth", { depth });
  return `${method} · ${scope}`;
}
