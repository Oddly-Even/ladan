import type { Metadata } from "next";
import { and, inArray } from "drizzle-orm";
import { Database, HeartPulse, Pause, RefreshCw } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/db/client";
import { crawlRun, crawlSource } from "@/lib/db/schema";
import { listAllDataSources } from "@/lib/data-sources/data-sources";
import { loadSourceHealthOverview } from "@/lib/health/source-overview";
import { loadSourceViewCounts } from "@/lib/sources/view-counts";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { listEmbeddingModelOptions } from "@/lib/providers/embedding-models";
import { listResourceTags, groupTagsByResourceId } from "@/lib/resource-tags";
import { loadCreators } from "@/lib/audit/creators";
import { getSession } from "@/lib/auth/session";
import { byDate, byNumber, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";
import { AddSourceTypePicker } from "@/app/[locale]/(app)/_components/add-source-type-picker";
import { listDisabledSourceTypes } from "@/lib/instance-settings/source-types";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { resourceTagFilterOptions } from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { KpiCell, KpiGrid, KPI_VALUE_CLASS } from "@/app/[locale]/(app)/_components/kpi-grid";
import { LiveRunsSummary } from "@/app/[locale]/(app)/_components/live-runs-summary";
import { SourceViewSwitcher } from "@/app/[locale]/(app)/_components/source-view-switcher";
import { mapServicesByCollectionIds } from "@/lib/services/relations";
import { type SourceRow } from "./sources-table";
import { SourcesList } from "./sources-list";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function positiveInt(value: string, fallback = 1): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const DEFAULT_SORT = "newest";
const SORT_VALUES = new Set(["newest", "nameAsc", "documents"]);
const SORT_OPTIONS: SortOption<SourceRow>[] = [
  {
    value: "newest",
    compare: thenBy(
      byDate((r) => r.createdAt, "desc"),
      byString((r) => r.id),
    ),
  },
  {
    value: "nameAsc",
    compare: thenBy(
      byString((r) => r.name),
      byString((r) => r.id),
    ),
  },
  {
    value: "documents",
    compare: thenBy(
      byNumber((r) => r.documentCount, "desc"),
      byString((r) => r.id),
    ),
  },
];

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Sources.overview");
  return { title: t("metaTitle") };
}

export default async function SourcesPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const [
    sources,
    collections,
    modelOptions,
    healthOverview,
    viewCounts,
    t,
    tSort,
    tCommon,
    tTags,
    format,
    disabledSourceTypes,
  ] = await Promise.all([
    listAllDataSources(),
    listCollectionsWithStats(),
    listEmbeddingModelOptions(),
    loadSourceHealthOverview(),
    loadSourceViewCounts(),
    getTranslations("Sources.overview"),
    getTranslations("Sort"),
    getTranslations("Common"),
    getTranslations("ResourceTags"),
    getFormatter(),
    listDisabledSourceTypes(),
  ]);

  // Källhälsa folded in: web/push/curated/dataset overview entries are keyed by
  // data_source id and map 1:1 onto rows here; per-file entries (collection-owned
  // uploads) have no data_source row and stay on the /health drill-down only.
  const healthById = new Map(healthOverview.all.map((entry) => [entry.id, entry]));

  // Tags resolve to the canonical entity: web rows carry their backing
  // crawl_source's tags (shared with /crawls), every other kind carries its own
  // data_source's tags.
  const crawlSourceIds = sources.flatMap((s) =>
    s.kind === "web" && s.crawlSourceId ? [s.crawlSourceId] : [],
  );
  const dataSourceIds = sources.flatMap((s) => (s.kind === "web" ? [] : [s.id]));
  const [crawlTagRows, dataTagRows, inflightRuns, crawlPausedRows] = await Promise.all([
    listResourceTags("crawl_source", crawlSourceIds),
    listResourceTags("data_source", dataSourceIds),
    // Live run state for web rows: ≤1 active (queued/running) run per source is
    // guaranteed by the crawl_run_one_active_per_source partial index. The
    // LiveRunsSummary banner's poll refreshes this page when runs start/finish.
    crawlSourceIds.length
      ? db
          .select({
            id: crawlRun.id,
            crawlSourceId: crawlRun.crawlSourceId,
            status: crawlRun.status,
            pagesCount: crawlRun.pagesCount,
            pagesToCrawl: crawlRun.pagesToCrawl,
          })
          .from(crawlRun)
          .where(
            and(
              inArray(crawlRun.crawlSourceId, crawlSourceIds),
              inArray(crawlRun.status, ["queued", "running"]),
            ),
          )
      : [],
    // Web rows pause on the crawl_source (the schedulable entity); every other
    // kind carries `paused` on its data_source row already.
    crawlSourceIds.length
      ? db
          .select({ id: crawlSource.id, paused: crawlSource.paused })
          .from(crawlSource)
          .where(inArray(crawlSource.id, crawlSourceIds))
      : [],
  ]);
  const inflightByCrawlSource = new Map(inflightRuns.map((run) => [run.crawlSourceId, run]));
  const crawlPausedById = new Map(crawlPausedRows.map((row) => [row.id, row.paused]));
  const crawlTagsById = groupTagsByResourceId(crawlTagRows);
  const dataTagsById = groupTagsByResourceId(dataTagRows);
  const tagsForRow = (s: (typeof sources)[number]) => {
    const rows =
      s.kind === "web" && s.crawlSourceId
        ? (crawlTagsById.get(s.crawlSourceId) ?? [])
        : (dataTagsById.get(s.id) ?? []);
    return rows.filter((r) => r.scope === "content").map((r) => ({ key: r.key, label: r.label }));
  };
  const availableCollections = collections
    .filter((c) => !c.externallyManaged)
    .map((c) => ({ slug: c.slug, name: c.name, embeddingModelName: c.modelName }));

  const documentCount = sources.reduce((sum, source) => sum + source.documentCount, 0);

  const servicesByCollection = await mapServicesByCollectionIds(
    sources.map((source) => source.collectionId),
  );
  const allRows: SourceRow[] = sources.map((source) => {
    const health = healthById.get(source.id);
    const inflight = source.crawlSourceId
      ? (inflightByCrawlSource.get(source.crawlSourceId) ?? null)
      : null;
    return {
      id: source.id,
      // Upload containers are machine-created ("Manual uploads") — show the
      // localized kind label instead; search/sort then match what is displayed.
      name: source.kind === "manual_upload" ? t("uploadContainerName") : source.name,
      slug: source.slug,
      kind: source.kind,
      authorityTier: source.authorityTier,
      sensitivity: source.sensitivity,
      collectionSlug: source.collectionSlug,
      collectionName: source.collectionName,
      crawlSourceId: source.crawlSourceId,
      documentCount: source.documentCount,
      tabularFileCount: source.tabularFileCount,
      tabularRowCount: source.tabularRowCount,
      failedDocumentCount: source.failedDocumentCount,
      indexingDocumentCount: source.indexingDocumentCount,
      runStatus: inflight ? (inflight.status === "running" ? "running" : "queued") : null,
      runId: inflight?.id ?? null,
      runPagesCount: inflight?.pagesCount ?? null,
      runPagesTotal: inflight?.pagesToCrawl ?? null,
      paused:
        source.kind === "web" && source.crawlSourceId
          ? (crawlPausedById.get(source.crawlSourceId) ?? false)
          : source.paused,
      nextRun: health?.nextRun ?? null,
      attention: (health?.attention ?? false) || source.failedDocumentCount > 0,
      healthReason: health?.reason ?? null,
      createdAt: new Date(source.createdAt).toISOString(),
      tags: tagsForRow(source),
      services: servicesByCollection.get(source.collectionId) ?? [],
      // Creator attribution is resolved only for the rendered page slice below;
      // allRows backs filtering/sorting/select-all and needs ids, not display.
      createdBy: null,
      createdByIsSelf: false,
    };
  });
  const attentionCount = allRows.filter((row) => row.attention).length;
  const runningCount = allRows.filter(
    (row) => row.runStatus !== null || row.indexingDocumentCount > 0,
  ).length;
  const pausedCount = allRows.filter((row) => row.paused).length;

  const query = firstParam(params.q);
  const tagOptions = resourceTagFilterOptions(
    allRows.flatMap((r) => r.tags),
    t("filters.allTags"),
    tTags,
  );
  const tagFilter = (() => {
    const v = firstParam(params.tag);
    return tagOptions.some((o) => o.value === v) ? v : "all";
  })();
  // ?kind=manual_upload is the Uppladdningar tab's address (uploads have no
  // spoke page), not a filter — mirrors the ?type= tab on /mcp-servers. Any
  // other kind value is ignored; the view switcher owns type navigation.
  const uploadView = firstParam(params.kind) === "manual_upload";
  const statusFilter = (() => {
    const v = firstParam(params.status);
    return v === "attention" || v === "ok" || v === "running" ? v : "all";
  })();
  const sortValue = SORT_VALUES.has(firstParam(params.sort))
    ? firstParam(params.sort)
    : DEFAULT_SORT;
  const normalizedQuery = query.trim().toLowerCase();
  const rows = sortRows(
    allRows.filter((r) => {
      if (uploadView && r.kind !== "manual_upload") return false;
      if (statusFilter === "attention" && !r.attention) return false;
      if (statusFilter === "ok" && r.attention) return false;
      if (statusFilter === "running" && !(r.runStatus !== null || r.indexingDocumentCount > 0))
        return false;
      if (tagFilter !== "all" && !r.tags.some((tag) => tag.key === tagFilter)) return false;
      if (!normalizedQuery) return true;
      return `${r.name} ${r.slug} ${r.collectionName ?? ""}`
        .toLowerCase()
        .includes(normalizedQuery);
    }),
    SORT_OPTIONS,
    sortValue,
    DEFAULT_SORT,
  );
  // On the upload tab the summary's denominator is upload rows only, so
  // "Visar X av Y" never implies rows hidden by something other than the facets.
  const totalInView = uploadView
    ? allRows.filter((r) => r.kind === "manual_upload").length
    : allRows.length;

  const requestedPage = positiveInt(firstParam(params.page));
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const currentPage = Math.min(requestedPage, pageCount);
  const pageSlice = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  // Creator resolves to the audited entity: a web row's create event is keyed
  // by its backing crawl_source (shared with /crawls); every other kind is
  // keyed by its data_source. Mirrors tagsForRow above.
  const session = await getSession();
  const [webCreators, dataCreators] = await Promise.all([
    loadCreators(
      "crawl_source",
      pageSlice.flatMap((r) => (r.kind === "web" && r.crawlSourceId ? [r.crawlSourceId] : [])),
    ),
    loadCreators(
      "data_source",
      pageSlice.flatMap((r) => (r.kind === "web" ? [] : [r.id])),
    ),
  ]);
  const pageRows: SourceRow[] = pageSlice.map((r) => {
    const createdBy =
      (r.kind === "web" && r.crawlSourceId
        ? webCreators.get(r.crawlSourceId)
        : dataCreators.get(r.id)) ?? null;
    return {
      ...r,
      createdBy,
      createdByIsSelf:
        !!createdBy && createdBy.kind === "operator" && createdBy.ref === session?.userId,
    };
  });
  const paginationParams = new URLSearchParams();
  for (const key of ["q", "sort", "tag", "status"] as const) {
    const value = firstParam(params[key]);
    if (value) paginationParams.set(key, value);
  }
  if (uploadView) paginationParams.set("kind", "manual_upload");

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={
          <AddSourceTypePicker
            availableCollections={availableCollections}
            embeddingModels={modelOptions.models}
            defaultEmbeddingModelId={modelOptions.defaultId}
            trigger={uploadView ? "file" : "picker"}
            excludeTypes={disabledSourceTypes}
          />
        }
      />

      <SourceViewSwitcher active={uploadView ? "upload" : "all"} counts={viewCounts} />

      <KpiGrid>
        <KpiCell
          icon={<Database className="size-4" strokeWidth={1.5} />}
          label={t("summary.total")}
          value={<span className={KPI_VALUE_CLASS}>{format.number(sources.length)}</span>}
          sub={t("summary.totalDetail", { count: documentCount })}
        />
        <KpiCell
          icon={<RefreshCw className="size-4" strokeWidth={1.5} />}
          label={t("summary.running")}
          value={<span className={KPI_VALUE_CLASS}>{format.number(runningCount)}</span>}
          sub={t("summary.runningDetail")}
        />
        <KpiCell
          icon={<Pause className="size-4" strokeWidth={1.5} />}
          label={t("summary.paused")}
          value={<span className={KPI_VALUE_CLASS}>{format.number(pausedCount)}</span>}
          sub={t("summary.pausedDetail")}
        />
        <KpiCell
          icon={<HeartPulse className="size-4" strokeWidth={1.5} />}
          label={t("summary.attention")}
          value={
            <span
              className={attentionCount > 0 ? `${KPI_VALUE_CLASS} text-warning` : KPI_VALUE_CLASS}
            >
              {format.number(attentionCount)}
            </span>
          }
          sub={attentionCount > 0 ? t("summary.attentionDetail") : t("summary.attentionNone")}
          href="/health"
        />
      </KpiGrid>

      <LiveRunsSummary />

      {sources.length === 0 ? (
        <EmptyState
          icon={<Database className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
        />
      ) : (
        <div>
          <ListFilterControls
            query={query}
            searchLabel={t("filters.searchLabel")}
            searchPlaceholder={t("filters.searchPlaceholder")}
            resetLabel={t("filters.reset")}
            emptyLabel={tCommon("noMatches")}
            facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
            resultSummary={t("filters.results", { count: rows.length, total: totalInView })}
            filters={[
              {
                name: "status",
                label: t("filters.statusLabel"),
                value: statusFilter,
                options: [
                  { value: "all", label: t("filters.allStatuses") },
                  { value: "running", label: t("status.running") },
                  { value: "attention", label: t("status.attention") },
                  { value: "ok", label: t("status.ok") },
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
                { value: "newest", label: tSort("options.newest") },
                { value: "nameAsc", label: tSort("options.nameAsc") },
                { value: "documents", label: tSort("options.documents") },
              ],
            }}
          />

          {rows.length > 0 ? (
            <SourcesList rows={pageRows} />
          ) : (
            <EmptyState
              icon={<Database className="size-5" strokeWidth={1.5} />}
              title={t("filters.emptyTitle")}
              description={t("filters.emptyDescription")}
            />
          )}

          <ListPagination
            pathname="/sources"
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
