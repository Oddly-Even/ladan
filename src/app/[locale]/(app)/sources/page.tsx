import type { Metadata } from "next";
import { Database, FileUp, Globe, Webhook } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { listAllDataSources } from "@/lib/data-sources/data-sources";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { listEmbeddingModelOptions } from "@/lib/providers/embedding-models";
import { byDate, byNumber, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";
import { AddSourceTypePicker } from "@/app/[locale]/(app)/_components/add-source-type-picker";
import { ImportSourcesDialog } from "@/app/[locale]/(app)/crawls/import-sources-dialog";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { KpiCell, KpiGrid, KPI_VALUE_CLASS } from "@/app/[locale]/(app)/_components/kpi-grid";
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
  const [sources, collections, modelOptions, t, tSort, tCommon, format] = await Promise.all([
    listAllDataSources(),
    listCollectionsWithStats(),
    listEmbeddingModelOptions(),
    getTranslations("Sources.overview"),
    getTranslations("Sort"),
    getTranslations("Common"),
    getFormatter(),
  ]);
  const availableCollections = collections
    .filter((c) => !c.externallyManaged)
    .map((c) => ({ slug: c.slug, name: c.name, embeddingModelName: c.modelName }));

  const counts = {
    web: sources.filter((source) => source.kind === "web").length,
    push: sources.filter((source) => source.kind === "push").length,
    manualUpload: sources.filter((source) => source.kind === "manual_upload").length,
  };
  const documentCount = sources.reduce((sum, source) => sum + source.documentCount, 0);

  const allRows: SourceRow[] = sources.map((source) => ({
    id: source.id,
    name: source.name,
    slug: source.slug,
    kind: source.kind,
    collectionSlug: source.collectionSlug,
    collectionName: source.collectionName,
    crawlSourceId: source.crawlSourceId,
    documentCount: source.documentCount,
    failedDocumentCount: source.failedDocumentCount,
    createdAt: new Date(source.createdAt).toISOString(),
  }));

  const query = firstParam(params.q);
  const sortValue = SORT_VALUES.has(firstParam(params.sort))
    ? firstParam(params.sort)
    : DEFAULT_SORT;
  const normalizedQuery = query.trim().toLowerCase();
  const rows = sortRows(
    allRows.filter((r) => {
      if (!normalizedQuery) return true;
      return `${r.name} ${r.slug} ${r.collectionName ?? ""}`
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
          <div className="flex items-center gap-2">
            <ImportSourcesDialog
              availableCollections={availableCollections}
              openButtonLabel={t("importSources")}
            />
            <AddSourceTypePicker
              availableCollections={availableCollections}
              embeddingModels={modelOptions.models}
              defaultEmbeddingModelId={modelOptions.defaultId}
            />
          </div>
        }
      />

      <KpiGrid>
        <KpiCell
          icon={<Database className="size-4" strokeWidth={1.5} />}
          label={t("summary.total")}
          value={<span className={KPI_VALUE_CLASS}>{format.number(sources.length)}</span>}
          sub={t("summary.totalDetail", { count: documentCount })}
        />
        <KpiCell
          icon={<Globe className="size-4" strokeWidth={1.5} />}
          label={t("summary.web")}
          value={<span className={KPI_VALUE_CLASS}>{format.number(counts.web)}</span>}
          sub={t("summary.webDetail")}
          href="/crawls"
        />
        <KpiCell
          icon={<Webhook className="size-4" strokeWidth={1.5} />}
          label={t("summary.push")}
          value={<span className={KPI_VALUE_CLASS}>{format.number(counts.push)}</span>}
          sub={t("summary.pushDetail")}
          href="/sources/push"
        />
        <KpiCell
          icon={<FileUp className="size-4" strokeWidth={1.5} />}
          label={t("summary.manualUpload")}
          value={<span className={KPI_VALUE_CLASS}>{format.number(counts.manualUpload)}</span>}
          sub={t("summary.manualUploadDetail")}
        />
      </KpiGrid>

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
