import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { Activity, Clock, Coins, FileCheck, RefreshCcw } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { loadHealthAggregates } from "@/lib/health/aggregates";
import { formatCost, formatDuration } from "@/lib/format";
import { listLiveRuns } from "@/lib/health/live-runs";
import { loadIndexHealth } from "@/lib/health/index-health";
import { LiveRunsTable } from "./_components/live-runs-table";
import { HealthTabs } from "./_components/health-tabs";
import { IndexHealthPanel } from "./_components/index-health-panel";

export const dynamic = "force-dynamic";
export const revalidate = 30;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Health.page");
  return { title: t("metaTitle") };
}

export default async function HealthPage() {
  const [t, format, aggregates, liveInitial, indexHealth] = await Promise.all([
    getTranslations("Health"),
    getFormatter(),
    loadHealthAggregates("24h"),
    listLiveRuns(),
    loadIndexHealth(),
  ]);

  const pct = (v: number) => format.number(v, { style: "percent", maximumFractionDigits: 1 });
  const num = (v: number) => format.number(v, { maximumFractionDigits: 1 });
  const cost = (v: number, currency: string | null) =>
    currency ? formatCost(v, currency, format) : num(v);

  return (
    <div>
      <PageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle", { window: t("windows.24h") })}
      />

      <HealthTabs
        overview={
          <>
            <section className="mb-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <KpiTile
                icon={<FileCheck className="size-4" strokeWidth={1.5} />}
                label={t("kpi.pagesPerHour")}
                value={num(aggregates.pagesIndexedPerHour)}
                hint={t("kpi.pagesPerHourHint")}
              />
              <KpiTile
                icon={<Activity className="size-4" strokeWidth={1.5} />}
                label={t("kpi.runSuccessRate")}
                value={pct(aggregates.runSuccessRate)}
                hint={t("kpi.runSuccessRateHint", {
                  ok: format.number(aggregates.runsCompleted),
                  partial: format.number(aggregates.runsPartial),
                  failed: format.number(aggregates.runsFailed),
                })}
              />
              <KpiTile
                icon={<RefreshCcw className="size-4" strokeWidth={1.5} />}
                label={t("kpi.cacheHitRatio")}
                value={pct(aggregates.cacheHitRatio)}
                hint={t("kpi.cacheHitRatioHint")}
              />
              <KpiTile
                icon={<Clock className="size-4" strokeWidth={1.5} />}
                label={t("kpi.runDuration")}
                value={`${formatDuration(aggregates.meanRunDurationMs)} · p95 ${formatDuration(aggregates.p95RunDurationMs)}`}
                hint={t("kpi.runDurationHint")}
              />
              <KpiTile
                icon={<Clock className="size-4" strokeWidth={1.5} />}
                label={t("kpi.meanLag")}
                value={formatDuration(
                  aggregates.meanLagMinutes === null ? null : aggregates.meanLagMinutes * 60_000,
                )}
                hint={t("kpi.meanLagHint")}
              />
              <KpiTile
                icon={<Coins className="size-4" strokeWidth={1.5} />}
                label={t("kpi.embedCost")}
                value={cost(aggregates.embedCostTotal, aggregates.embedCostCurrency)}
                hint={t("kpi.embedCostHint")}
              />
            </section>

            <section className="mb-8 grid gap-3">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-base font-medium tracking-[-0.01em]">{t("liveRuns.title")}</h2>
                <span className="text-muted-foreground text-[11px]">
                  {t("liveRuns.refreshHint")}
                </span>
              </div>
              <LiveRunsTable
                initial={liveInitial.map((r) => ({
                  runId: r.runId,
                  crawlSourceId: r.crawlSourceId,
                  sourceUrl: r.sourceUrl,
                  status: r.status,
                  startedAt: r.startedAt?.toISOString() ?? null,
                  createdAt: r.createdAt.toISOString(),
                  elapsedMs: r.elapsedMs,
                }))}
              />
            </section>

            <section className="grid gap-3">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-base font-medium tracking-[-0.01em]">
                  {t("topFailures.title")}
                </h2>
                <span className="text-muted-foreground text-[11px]">
                  {t("topFailures.subtitle", { window: t("windows.24h") })}
                </span>
              </div>
              {aggregates.topFailingSources.length === 0 ? (
                <Card className="px-4 py-8 text-center">
                  <p className="text-muted-foreground text-[12px]">{t("topFailures.empty")}</p>
                </Card>
              ) : (
                <Card className="overflow-hidden p-0">
                  <Table className="table-fixed">
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="text-muted-foreground w-1/2 px-4 text-[11px] font-normal tracking-wide uppercase">
                          {t("topFailures.columns.source")}
                        </TableHead>
                        <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                          {t("topFailures.columns.runs")}
                        </TableHead>
                        <TableHead className="text-muted-foreground pr-4 text-right text-[11px] font-normal tracking-wide uppercase">
                          {t("topFailures.columns.failureRate")}
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {aggregates.topFailingSources.map((s) => (
                        <TableRow key={s.crawlSourceId}>
                          <TableCell className="overflow-hidden px-4 py-2 font-mono text-[12px]">
                            <Link
                              href={`/sources/${s.crawlSourceId}`}
                              className="text-foreground hover:text-brand block truncate underline-offset-4 hover:underline"
                            >
                              {s.url}
                            </Link>
                          </TableCell>
                          <TableCell className="text-muted-foreground py-2 text-[12px]">
                            {t("topFailures.runCount", {
                              failed: format.number(s.failedRuns),
                              total: format.number(s.totalRuns),
                            })}
                          </TableCell>
                          <TableCell className="py-2 pr-4 text-right">
                            <Badge variant={s.failureRate > 0.5 ? "destructive" : "warning"}>
                              {pct(s.failureRate)}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Card>
              )}
            </section>
          </>
        }
        index={<IndexHealthPanel rows={indexHealth} />}
      />
    </div>
  );
}

function KpiTile({
  icon,
  label,
  value,
  hint,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <Card className="grid gap-1 px-4 py-3">
      <div className="text-muted-foreground flex items-center gap-1.5 text-[11px] tracking-wide uppercase">
        {icon}
        <span>{label}</span>
      </div>
      <div className="text-foreground text-[20px] leading-7 font-semibold tracking-[-0.015em]">
        {value}
      </div>
      {hint ? <div className="text-muted-foreground text-[11px]">{hint}</div> : null}
    </Card>
  );
}
