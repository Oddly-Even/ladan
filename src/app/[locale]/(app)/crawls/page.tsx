import type { Metadata } from "next";
import type { ComponentType } from "react";
import { AlertTriangle, Clock, Globe, PauseCircle, RefreshCw } from "lucide-react";
import { and, desc, inArray } from "drizzle-orm";
import { getFormatter, getTranslations } from "next-intl/server";

import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/db/client";
import { crawlRun } from "@/lib/db/schema";
import { computeSourceHealth, isAttentionKind } from "@/lib/health/source-health";
import { listAllCrawlSources } from "@/lib/sources/crawl-sources";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { currentDomainScope } from "@/lib/auth/authz";
import { listEmbeddingModelOptions } from "@/lib/providers/embedding-models";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { byDate, byNumber, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { resourceTagFilterOptions } from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { NewSourceDialog } from "@/app/[locale]/(app)/collections/[slug]/new-source-dialog";
import { ImportSourcesDialog } from "./import-sources-dialog";
import { type CrawlRow } from "./crawls-table";
import { CrawlsList } from "./crawls-list";
import { LiveRunsSummary } from "./_components/live-runs-summary";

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

const CRAWL_DEFAULT_SORT = "lastFinished";
const CRAWL_SORT_VALUES = new Set(["lastFinished", "url", "cadence", "cost"]);

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Sources.index");
  return { title: t("metaTitle") };
}

export default async function SourcesIndexPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const scope = await currentDomainScope();
  const [sources, collections, modelOptions, t, tTags, format, tCommon] = await Promise.all([
    listAllCrawlSources(scope),
    listCollectionsWithStats(scope),
    listEmbeddingModelOptions(),
    getTranslations("Sources.index"),
    getTranslations("ResourceTags"),
    getFormatter(),
    getTranslations("Common"),
  ]);
  const tSort = await getTranslations("Sort");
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
    const health = computeSourceHealth({
      source: {
        refreshIntervalMinutes: source.refreshIntervalMinutes,
        nextRefreshAt: source.nextRefreshAt,
        autoRefresh: source.autoRefresh,
        paused: source.paused,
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
  const sortValue = CRAWL_SORT_VALUES.has(firstParam(params.sort))
    ? firstParam(params.sort)
    : CRAWL_DEFAULT_SORT;
  // Typed against the sourceRow shape so the comparators stay close to the data.
  const sortOptions: SortOption<(typeof sourceRows)[number]>[] = [
    {
      value: "lastFinished",
      compare: thenBy(
        byDate((r) => r.last?.finishedAt ?? null, "desc"),
        byString((r) => r.source.id),
      ),
    },
    {
      value: "url",
      compare: thenBy(
        byString((r) => r.source.url),
        byString((r) => r.source.id),
      ),
    },
    {
      value: "cadence",
      compare: thenBy(
        // Manual sources have no cadence — sort them after every scheduled one.
        byNumber((r) => (r.source.autoRefresh ? r.source.refreshIntervalMinutes : Infinity), "asc"),
        byString((r) => r.source.id),
      ),
    },
    {
      value: "cost",
      compare: thenBy(
        byNumber((r) => r.source.embedCost30d, "desc"),
        byString((r) => r.source.id),
      ),
    },
  ];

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
    // Manual sources have no cadence, so they never match a cadence bucket.
    if (cadenceFilter === "frequent" && (!s.autoRefresh || s.refreshIntervalMinutes >= 24 * 60))
      return false;
    if (cadenceFilter === "daily" && (!s.autoRefresh || s.refreshIntervalMinutes !== 24 * 60))
      return false;
    if (cadenceFilter === "slow" && (!s.autoRefresh || s.refreshIntervalMinutes <= 24 * 60))
      return false;
    if (tagFilter !== "all" && !s.tags.some((tag) => tag.key === tagFilter)) return false;
    return true;
  });
  const sortedRows = sortRows(filteredRows, sortOptions, sortValue, CRAWL_DEFAULT_SORT);
  const pageCount = Math.max(1, Math.ceil(sortedRows.length / PAGE_SIZE));
  const currentPage = Math.min(requestedPage, pageCount);
  const pageRows = sortedRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const toCrawlRow = ({
    source: s,
    last,
    running,
    statusRun,
    health,
  }: (typeof sortedRows)[number]): CrawlRow => ({
    id: s.id,
    url: s.url,
    crawlType: s.crawlType,
    tags: s.tags,
    cadenceMinutes: s.refreshIntervalMinutes,
    autoRefresh: s.autoRefresh,
    healthKind: health.kind,
    healthReason: health.reason,
    runStatus: statusRun?.status ?? null,
    runTerminationReason: statusRun?.terminationReason ?? null,
    lastFinishedAt: last?.finishedAt ? new Date(last.finishedAt).toISOString() : null,
    running: Boolean(running),
    runningRunId: running?.id ?? null,
    embedCost30d: s.embedCost30d,
    embedCostCurrency: s.embedCostCurrency,
    collectionCount: s.collections.length,
    paused: s.paused,
    linkedCollections: s.collections.map((c) => ({ slug: c.slug, name: c.name })),
  });
  const crawlRows: CrawlRow[] = pageRows.map(toCrawlRow);
  // All rows matching the current filter (across pages) so the bulk bar can
  // offer "select all N", not just the visible page.
  const allCrawlRows: CrawlRow[] = sortedRows.map(toCrawlRow);
  const paginationParams = new URLSearchParams();
  for (const key of ["q", "collection", "status", "cadence", "tag", "sort"] as const) {
    const value = firstParam(params[key]);
    if (value && value !== "all") paginationParams.set(key, value);
  }

  return (
    <div>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={
          <div className="flex items-center gap-2">
            <ImportSourcesDialog
              availableCollections={availableCollections}
              openButtonLabel={t("importSources")}
            />
            <NewSourceDialog
              availableCollections={availableCollections}
              embeddingModels={modelOptions.models}
              defaultEmbeddingModelId={modelOptions.defaultId}
              autoOpen={openNewWebSource}
              openButtonLabel={t("addWebSource")}
            />
          </div>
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
          <LiveRunsSummary />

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
            query={query}
            searchLabel={t("filters.searchLabel")}
            searchPlaceholder={t("filters.searchPlaceholder")}
            resetLabel={t("filters.reset")}
            emptyLabel={tCommon("noMatches")}
            facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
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
            sort={{
              value: sortValue,
              label: tSort("label"),
              options: [
                { value: "lastFinished", label: tSort("options.lastFinished") },
                { value: "url", label: tSort("options.url") },
                { value: "cadence", label: tSort("options.cadence") },
                { value: "cost", label: tSort("options.cost") },
              ],
            }}
          />

          {pageRows.length > 0 ? (
            <CrawlsList
              rows={crawlRows}
              allRows={allCrawlRows}
              availableCollections={availableCollections}
            />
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
