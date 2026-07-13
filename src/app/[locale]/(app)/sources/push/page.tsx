import type { Metadata } from "next";
import { CheckCircle2, Clock, Webhook, XCircle } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { KpiCell, KpiGrid, KPI_VALUE_CLASS } from "@/app/[locale]/(app)/_components/kpi-grid";
import { listAllDataSources } from "@/lib/data-sources/data-sources";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { listEmbeddingModelOptions } from "@/lib/providers/embedding-models";
import { loadSourceViewCounts } from "@/lib/sources/view-counts";
import { byDate, byNumber, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { SourceViewSwitcher } from "@/app/[locale]/(app)/_components/source-view-switcher";
import { CreatePushSourceButton } from "./create-push-source-button";
import { type PushSourceRow } from "./push-sources-table";
import { PushSourcesList } from "./push-sources-list";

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
const SORT_OPTIONS: SortOption<PushSourceRow>[] = [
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
      byNumber((r) => r.readyCount, "desc"),
      byString((r) => r.id),
    ),
  },
];

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Sources.push");
  return { title: t("metaTitle") };
}

export default async function PushSourcesPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const [sources, collections, modelOptions, viewCounts, t, tSort, tCommon, format] =
    await Promise.all([
      listAllDataSources(),
      listCollectionsWithStats(),
      listEmbeddingModelOptions(),
      loadSourceViewCounts(),
      getTranslations("Sources.push"),
      getTranslations("Sort"),
      getTranslations("Common"),
      getFormatter(),
    ]);
  const availableCollections = collections
    .filter((c) => !c.externallyManaged)
    .map((c) => ({ slug: c.slug, name: c.name, embeddingModelName: c.modelName }));

  const pushSources = sources.filter((s) => s.kind === "push");
  const totals = pushSources.reduce(
    (acc, s) => {
      acc.ready += s.readyDocumentCount;
      acc.failed += s.failedDocumentCount;
      acc.pending += Math.max(0, s.documentCount - s.readyDocumentCount - s.failedDocumentCount);
      return acc;
    },
    { ready: 0, failed: 0, pending: 0 },
  );

  const allRows: PushSourceRow[] = pushSources.map((s) => ({
    id: s.id,
    name: s.name,
    slug: s.slug,
    collectionSlug: s.collectionSlug,
    collectionName: s.collectionName,
    readyCount: s.readyDocumentCount,
    failedCount: s.failedDocumentCount,
    paused: s.paused,
    createdAt: new Date(s.createdAt).toISOString(),
  }));

  const query = firstParam(params.q);
  const sortValue = SORT_VALUES.has(firstParam(params.sort))
    ? firstParam(params.sort)
    : DEFAULT_SORT;
  const normalizedQuery = query.trim().toLowerCase();
  const rows = sortRows(
    allRows.filter((r) => {
      if (!normalizedQuery) return true;
      return `${r.name} ${r.slug ?? ""} ${r.collectionName}`
        .toLowerCase()
        .includes(normalizedQuery);
    }),
    SORT_OPTIONS,
    sortValue,
    DEFAULT_SORT,
  );

  const requestedPage = positiveInt(firstParam(params.page));
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const currentPage = Math.min(requestedPage, pageCount);
  const pageRows = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const paginationParams = new URLSearchParams();
  for (const key of ["q", "sort"] as const) {
    const value = firstParam(params[key]);
    if (value) paginationParams.set(key, value);
  }

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={
          <CreatePushSourceButton
            availableCollections={availableCollections}
            embeddingModels={modelOptions.models}
            defaultEmbeddingModelId={modelOptions.defaultId}
          />
        }
      />

      <SourceViewSwitcher active="push" counts={viewCounts} />

      <KpiGrid>
        <KpiCell
          icon={<Webhook className="size-4" strokeWidth={1.5} />}
          label={t("summary.sources")}
          value={<span className={KPI_VALUE_CLASS}>{format.number(pushSources.length)}</span>}
          sub={t("summary.sourcesDetail")}
        />
        <KpiCell
          icon={<Clock className="size-4" strokeWidth={1.5} />}
          label={t("summary.pending")}
          value={<span className={KPI_VALUE_CLASS}>{format.number(totals.pending)}</span>}
          sub={t("summary.pendingDetail")}
        />
        <KpiCell
          icon={<CheckCircle2 className="size-4" strokeWidth={1.5} />}
          label={t("summary.ready")}
          value={<span className={KPI_VALUE_CLASS}>{format.number(totals.ready)}</span>}
          sub={t("summary.readyDetail")}
        />
        <KpiCell
          icon={<XCircle className="size-4" strokeWidth={1.5} />}
          label={t("summary.failed")}
          value={<span className={KPI_VALUE_CLASS}>{format.number(totals.failed)}</span>}
          sub={t("summary.failedDetail")}
        />
      </KpiGrid>

      {pushSources.length === 0 ? (
        <EmptyState
          icon={<Webhook className="size-5" strokeWidth={1.5} />}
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
            resultSummary={t("filters.results", { count: rows.length, total: allRows.length })}
            filters={[]}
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
            <PushSourcesList rows={pageRows} />
          ) : (
            <EmptyState
              icon={<Webhook className="size-5" strokeWidth={1.5} />}
              title={t("filters.emptyTitle")}
              description={t("filters.emptyDescription")}
            />
          )}

          <ListPagination
            pathname="/sources/push"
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
