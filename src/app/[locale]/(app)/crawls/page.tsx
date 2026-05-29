import type { Metadata } from "next";
import type { ComponentType } from "react";
import { AlertTriangle, Clock, Globe, PauseCircle, RefreshCw } from "lucide-react";
import { and, desc, inArray } from "drizzle-orm";
import { getFormatter, getNow, getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { HealthBadge } from "@/components/health-badge";
import { formatCost } from "@/lib/format";
import { db } from "@/lib/db/client";
import { crawlRun } from "@/lib/db/schema";
import { computeSourceHealth, isAttentionKind } from "@/lib/health/source-health";
import { listAllCrawlSources } from "@/lib/sources/crawl-sources";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { RunStatusPill } from "@/app/[locale]/(app)/_components/run-status-pill";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import {
  ResourceTagBadges,
  resourceTagFilterOptions,
} from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { NewSourceDialog } from "@/app/[locale]/(app)/collections/[slug]/new-source-dialog";
import { SourceRowActions } from "./source-row-actions";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 20;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function positiveInt(value: string, fallback = 1): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function option(value: string, allowed: Set<string>): string {
  return allowed.has(value) ? value : "all";
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Sources.index");
  return { title: t("metaTitle") };
}

/**
 * Normalize an interval-in-minutes to a compact human-readable form.
 * Hours is the largest natural unit for refresh cadence — operators set
 * "24 h" much more often than "1 day". Falls back to a hybrid for
 * non-whole-hour values (e.g. 90 → "1 h 30 min").
 */
function formatCadence(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder === 0 ? `${hours} h` : `${hours} h ${remainder} min`;
}

export default async function SourcesIndexPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const [sources, collections, t, tTags, format, now] = await Promise.all([
    listAllCrawlSources(),
    listCollectionsWithStats(),
    getTranslations("Sources.index"),
    getTranslations("ResourceTags"),
    getFormatter(),
    getNow(),
  ]);
  const availableCollections = collections
    .filter((c) => !c.externallyManaged)
    .map((c) => ({ slug: c.slug, name: c.name, embeddingModelName: c.modelName }));

  const sourceIds = sources.map((s) => s.id);
  const [lastTerminal, inflight] = sourceIds.length
    ? await Promise.all([
        db
          .select()
          .from(crawlRun)
          .where(
            and(
              inArray(crawlRun.crawlSourceId, sourceIds),
              inArray(crawlRun.status, ["completed", "failed", "cancelled"]),
            ),
          )
          .orderBy(crawlRun.crawlSourceId, desc(crawlRun.createdAt)),
        db
          .select()
          .from(crawlRun)
          .where(
            and(
              inArray(crawlRun.crawlSourceId, sourceIds),
              inArray(crawlRun.status, ["queued", "running"]),
            ),
          ),
      ])
    : [[], []];

  const lastBySource = new Map<string, (typeof lastTerminal)[number]>();
  for (const row of lastTerminal) {
    if (!lastBySource.has(row.crawlSourceId)) lastBySource.set(row.crawlSourceId, row);
  }
  const inflightBySource = new Map<string, (typeof inflight)[number]>();
  for (const row of inflight) inflightBySource.set(row.crawlSourceId, row);

  const sourceRows = sources.map((source) => {
    const last = lastBySource.get(source.id) ?? null;
    const running = inflightBySource.get(source.id) ?? null;
    const health = source.paused
      ? ({ kind: "paused", reason: "" } as const)
      : computeSourceHealth({
          source: {
            refreshIntervalMinutes: source.refreshIntervalMinutes,
            nextRefreshAt: source.nextRefreshAt,
          },
          lastRun: last,
          runningRun: running,
          p95DurationMs: null,
        });
    return {
      source,
      last,
      running,
      statusRun: running ?? last,
      health,
    };
  });

  const collectionFilterOptions = new Set(["all", ...collections.map((c) => c.slug)]);
  const query = firstParam(params.q);
  const openNewWebSource = firstParam(params.new) === "web";
  const collectionFilter = option(firstParam(params.collection), collectionFilterOptions);
  const statusFilter = option(
    firstParam(params.status),
    new Set(["all", "attention", "ok", "running", "paused", "stale", "failed", "unlinked"]),
  );
  const cadenceFilter = option(
    firstParam(params.cadence),
    new Set(["all", "frequent", "daily", "slow"]),
  );
  const tagOptions = resourceTagFilterOptions(
    sources.flatMap((source) => source.tags),
    t("filters.allTags"),
    tTags,
  );
  const tagFilter = option(
    firstParam(params.tag),
    new Set(tagOptions.map((tagOption) => tagOption.value)),
  );
  const requestedPage = positiveInt(firstParam(params.page));

  const runningCount = sourceRows.filter(
    (row) => row.running?.status === "queued" || row.running?.status === "running",
  ).length;
  const pausedCount = sourceRows.filter((row) => row.source.paused).length;
  const staleCount = sourceRows.filter((row) => row.health.kind === "overdue").length;
  const failedCount = sourceRows.filter(
    (row) => row.last?.status === "failed" || row.health.kind === "partial",
  ).length;
  const attentionCount = sourceRows.filter((row) => isAttentionKind(row.health.kind)).length;
  const normalizedQuery = query.trim().toLowerCase();
  const filteredRows = sourceRows.filter(({ source: s, last, running, health }) => {
    if (normalizedQuery) {
      const haystack = [
        s.url,
        ...s.collections.flatMap((collection) => [collection.name, collection.slug]),
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(normalizedQuery)) return false;
    }
    if (
      collectionFilter !== "all" &&
      !s.collections.some((collection) => collection.slug === collectionFilter)
    ) {
      return false;
    }
    if (statusFilter === "attention" && !isAttentionKind(health.kind)) return false;
    if (statusFilter === "ok" && health.kind !== "ok") return false;
    if (statusFilter === "running" && !running) return false;
    if (statusFilter === "paused" && !s.paused) return false;
    if (statusFilter === "stale" && health.kind !== "overdue") return false;
    if (statusFilter === "failed" && last?.status !== "failed" && health.kind !== "partial") {
      return false;
    }
    if (statusFilter === "unlinked" && s.collections.length > 0) return false;
    if (cadenceFilter === "frequent" && s.refreshIntervalMinutes >= 24 * 60) return false;
    if (cadenceFilter === "daily" && s.refreshIntervalMinutes !== 24 * 60) return false;
    if (cadenceFilter === "slow" && s.refreshIntervalMinutes <= 24 * 60) return false;
    if (tagFilter !== "all" && !s.tags.some((tag) => tag.key === tagFilter)) return false;
    return true;
  });
  const pageCount = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const currentPage = Math.min(requestedPage, pageCount);
  const pageRows = filteredRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const paginationParams = new URLSearchParams();
  for (const key of ["q", "collection", "status", "cadence", "tag"] as const) {
    const value = firstParam(params[key]);
    if (value && value !== "all") paginationParams.set(key, value);
  }

  return (
    <div>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={
          <NewSourceDialog
            availableCollections={availableCollections}
            autoOpen={openNewWebSource}
            openButtonLabel={t("addWebSource")}
          />
        }
      />

      {sources.length === 0 ? (
        <EmptyState
          icon={<Globe className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
        />
      ) : (
        <div className="grid gap-4">
          <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <CrawlSummaryCard
              icon={RefreshCw}
              label={t("summary.inFlight")}
              value={format.number(runningCount)}
              detail={t("summary.inFlightDetail")}
            />
            <CrawlSummaryCard
              icon={PauseCircle}
              label={t("summary.paused")}
              value={format.number(pausedCount)}
              detail={t("summary.pausedDetail")}
            />
            <CrawlSummaryCard
              icon={Clock}
              label={t("summary.stale")}
              value={format.number(staleCount)}
              detail={t("summary.staleDetail")}
            />
            <CrawlSummaryCard
              icon={AlertTriangle}
              label={t("summary.failed")}
              value={format.number(failedCount)}
              detail={t("summary.failedDetail", { count: attentionCount })}
            />
          </section>

          <ListFilterControls
            key={`${query}|${collectionFilter}|${statusFilter}|${cadenceFilter}|${tagFilter}`}
            query={query}
            searchLabel={t("filters.searchLabel")}
            searchPlaceholder={t("filters.searchPlaceholder")}
            submitLabel={t("filters.apply")}
            resetLabel={t("filters.reset")}
            resultSummary={t("filters.results", {
              count: filteredRows.length,
              total: sources.length,
            })}
            filters={[
              {
                name: "collection",
                label: t("filters.collectionLabel"),
                value: collectionFilter,
                options: [
                  { value: "all", label: t("filters.allCollections") },
                  ...collections.map((collection) => ({
                    value: collection.slug,
                    label: collection.name,
                  })),
                ],
              },
              {
                name: "status",
                label: t("filters.statusLabel"),
                value: statusFilter,
                options: [
                  { value: "all", label: t("filters.allStatus") },
                  { value: "attention", label: t("filters.needsAttention") },
                  { value: "ok", label: t("filters.ok") },
                  { value: "running", label: t("filters.running") },
                  { value: "paused", label: t("filters.paused") },
                  { value: "stale", label: t("filters.stale") },
                  { value: "failed", label: t("filters.failed") },
                  { value: "unlinked", label: t("filters.unlinked") },
                ],
              },
              {
                name: "cadence",
                label: t("filters.cadenceLabel"),
                value: cadenceFilter,
                options: [
                  { value: "all", label: t("filters.allCadence") },
                  { value: "frequent", label: t("filters.frequentCadence") },
                  { value: "daily", label: t("filters.dailyCadence") },
                  { value: "slow", label: t("filters.slowCadence") },
                ],
              },
              {
                name: "tag",
                label: t("filters.tagLabel"),
                value: tagFilter,
                options: tagOptions,
              },
            ]}
          />

          {pageRows.length > 0 ? (
            <Card className="overflow-hidden p-0">
              <Table className="table-fixed">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                      {t("columns.url")}
                    </TableHead>
                    <TableHead className="text-muted-foreground w-20 text-[11px] font-normal tracking-wide uppercase">
                      {t("columns.cadence")}
                    </TableHead>
                    <TableHead className="text-muted-foreground w-16 text-[11px] font-normal tracking-wide uppercase">
                      {t("columns.health")}
                    </TableHead>
                    <TableHead className="text-muted-foreground w-24 text-[11px] font-normal tracking-wide uppercase">
                      {t("columns.lastStatus")}
                    </TableHead>
                    <TableHead className="text-muted-foreground w-36 text-[11px] font-normal tracking-wide uppercase">
                      {t("columns.lastRun")}
                    </TableHead>
                    <TableHead className="text-muted-foreground w-28 text-[11px] font-normal tracking-wide uppercase">
                      {t("columns.cost30d")}
                    </TableHead>
                    <TableHead className="text-muted-foreground w-24 text-[11px] font-normal tracking-wide uppercase">
                      {t("columns.collections")}
                    </TableHead>
                    <TableHead className="w-10 pr-4" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pageRows.map(({ source: s, last, running, statusRun, health }) => (
                    <TableRow key={s.id}>
                      <TableCell className="px-4 py-2">
                        <div className="grid min-w-0 gap-1">
                          <Link
                            href={`/crawls/${s.id}`}
                            className="text-foreground hover:text-brand block truncate font-mono text-[12px] underline-offset-4 hover:underline"
                          >
                            {s.url}
                          </Link>
                          <ResourceTagBadges tags={s.tags} compact />
                        </div>
                      </TableCell>
                      <TableCell className="py-2 font-mono text-[12px]">
                        {formatCadence(s.refreshIntervalMinutes)}
                      </TableCell>
                      <TableCell className="py-2">
                        {health.kind === "ok" ? (
                          <span className="text-muted-foreground text-[12px]">{t("ok")}</span>
                        ) : (
                          <HealthBadge kind={health.kind} reason={health.reason} />
                        )}
                      </TableCell>
                      <TableCell className="py-2">
                        {statusRun ? (
                          <RunStatusPill
                            status={statusRun.status}
                            terminationReason={statusRun.terminationReason}
                          />
                        ) : (
                          <span className="text-muted-foreground text-[12px]">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-muted-foreground py-2 text-[12px]">
                        {last?.finishedAt
                          ? format.relativeTime(new Date(last.finishedAt), now)
                          : running
                            ? t("runInFlight")
                            : "—"}
                      </TableCell>
                      <TableCell className="text-muted-foreground py-2 font-mono text-[12px]">
                        {s.embedCostCurrency
                          ? formatCost(s.embedCost30d, s.embedCostCurrency, format)
                          : "—"}
                      </TableCell>
                      <TableCell className="text-muted-foreground py-2 text-[12px]">
                        {s.collections.length === 0 ? (
                          <span className="text-warning">{t("noCollections")}</span>
                        ) : (
                          format.number(s.collections.length)
                        )}
                      </TableCell>
                      <TableCell className="py-2 pr-4">
                        <SourceRowActions
                          sourceId={s.id}
                          sourceUrl={s.url}
                          paused={s.paused}
                          linkedCollections={s.collections.map((c) => ({
                            slug: c.slug,
                            name: c.name,
                          }))}
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          ) : (
            <EmptyState
              icon={<Globe className="size-5" strokeWidth={1.5} />}
              title={t("filters.emptyTitle")}
              description={t("filters.emptyDescription")}
            />
          )}

          <ListPagination
            pathname="/crawls"
            searchParams={paginationParams}
            currentPage={currentPage}
            pageCount={pageCount}
            labels={{
              previous: t("pagination.previous"),
              next: t("pagination.next"),
              page: (page) => t("pagination.page", { page }),
            }}
          />
        </div>
      )}
    </div>
  );
}

function CrawlSummaryCard({
  icon: Icon,
  label,
  value,
  detail,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <Card className="grid gap-1 px-4 py-3">
      <div className="text-muted-foreground flex items-center gap-1.5 text-[11px] tracking-wide uppercase">
        <Icon className="size-4" strokeWidth={1.5} />
        <span>{label}</span>
      </div>
      <div className="text-foreground text-[20px] leading-7 font-semibold tracking-[-0.015em]">
        {value}
      </div>
      <div className="text-muted-foreground text-[11px]">{detail}</div>
    </Card>
  );
}
