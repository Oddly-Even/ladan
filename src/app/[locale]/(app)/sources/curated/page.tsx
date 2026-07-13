import type { Metadata } from "next";
import { NotebookPen } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Callout } from "@/components/ui/callout";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { authzFromSession } from "@/lib/auth/authz";
import { getSession } from "@/lib/auth/session";
import { loadCreators } from "@/lib/audit/creators";
import { listCuratedSourcesCommand } from "@/lib/commands/curated";
import { curatedTypeCountsBySource } from "@/lib/data-sources/data-sources";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { listEmbeddingModelOptions } from "@/lib/providers/embedding-models";
import { listResourceTags, groupTagsByResourceId } from "@/lib/resource-tags";
import { loadSourceViewCounts } from "@/lib/sources/view-counts";
import { byDate, byNumber, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";
import { SourceViewSwitcher } from "@/app/[locale]/(app)/_components/source-view-switcher";
import { type CuratedRow } from "./_components/curated-table";
import { CuratedList } from "./_components/curated-list";
import { MarkdownMark } from "./_components/markdown-mark";
import { NewCuratedSourceButton } from "./_components/new-curated-source-button";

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

const DEFAULT_SORT = "lastEdited";
const SORT_VALUES = new Set(["lastEdited", "newest", "nameAsc", "documents"]);
const SORT_OPTIONS: SortOption<CuratedRow>[] = [
  {
    value: "lastEdited",
    compare: thenBy(
      byDate((r) => r.lastEditedAt, "desc"),
      byString((r) => r.id),
    ),
  },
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
  const t = await getTranslations("Sources.curated");
  return { title: t("metaTitle") };
}

export default async function CuratedSourcesPage({ searchParams }: { searchParams: SearchParams }) {
  const authz = await authzFromSession();
  const params = await searchParams;
  const [t, tSort, tCommon, sources, collections, modelOptions, viewCounts] = await Promise.all([
    getTranslations("Sources.curated"),
    getTranslations("Sort"),
    getTranslations("Common"),
    listCuratedSourcesCommand(authz),
    listCollectionsWithStats(),
    listEmbeddingModelOptions(),
    loadSourceViewCounts(),
  ]);
  const sourceIds = sources.map((s) => s.id);
  const [typeCounts, tagRows] = await Promise.all([
    curatedTypeCountsBySource(sourceIds),
    listResourceTags("data_source", sourceIds),
  ]);
  const tagsById = groupTagsByResourceId(tagRows);

  const allRows: CuratedRow[] = sources.map((s) => ({
    id: s.id,
    name: s.name,
    collectionSlug: s.collectionSlug,
    collectionName: s.collectionName,
    documentCount: s.documentCount,
    types: typeCounts.get(s.id) ?? [],
    lastEditedAt: s.lastDocumentUpdatedAt ? s.lastDocumentUpdatedAt.toISOString() : null,
    createdAt: new Date(s.createdAt).toISOString(),
    tags: (tagsById.get(s.id) ?? [])
      .filter((r) => r.scope === "content")
      .map((r) => ({ key: r.key, label: r.label })),
    // Creator attribution is resolved only for the rendered page slice below;
    // allRows backs filtering/sorting/select-all and needs ids, not display.
    createdBy: null,
    createdByIsSelf: false,
  }));

  const availableCollections = collections
    .filter((c) => !c.externallyManaged)
    .map((c) => ({ slug: c.slug, name: c.name, embeddingModelName: c.modelName }));

  const query = firstParam(params.q);
  // Facet keyed by the collection's stable slug; labelled with its name.
  const collectionOptions = [...new Map(allRows.map((r) => [r.collectionSlug, r.collectionName]))]
    .map(([slug, name]) => ({ value: slug, label: name }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const collectionFilter = (() => {
    const v = firstParam(params.collection);
    return collectionOptions.some((o) => o.value === v) ? v : "all";
  })();
  const sortValue = SORT_VALUES.has(firstParam(params.sort))
    ? firstParam(params.sort)
    : DEFAULT_SORT;
  const normalizedQuery = query.trim().toLowerCase();
  const rows = sortRows(
    allRows.filter(
      (r) =>
        (collectionFilter === "all" || r.collectionSlug === collectionFilter) &&
        (!normalizedQuery ||
          `${r.name} ${r.collectionName}`.toLowerCase().includes(normalizedQuery)),
    ),
    SORT_OPTIONS,
    sortValue,
    DEFAULT_SORT,
  );
  const filteredDocs = rows.reduce((sum, r) => sum + r.documentCount, 0);

  const requestedPage = positiveInt(firstParam(params.page));
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const currentPage = Math.min(requestedPage, pageCount);
  const pageSlice = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  // Creator attribution (audit-log derived) for the rendered slice only.
  const session = await getSession();
  const creators = await loadCreators(
    "data_source",
    pageSlice.map((r) => r.id),
  );
  const pageRows: CuratedRow[] = pageSlice.map((r) => {
    const createdBy = creators.get(r.id) ?? null;
    return {
      ...r,
      createdBy,
      createdByIsSelf:
        !!createdBy && createdBy.kind === "operator" && createdBy.ref === session?.userId,
    };
  });
  const paginationParams = new URLSearchParams();
  for (const key of ["q", "sort", "collection"] as const) {
    const value = firstParam(params[key]);
    if (value) paginationParams.set(key, value);
  }

  return (
    <div className="grid gap-6">
      <PageHeader
        eyebrow={
          <>
            <MarkdownMark className="w-3.5" />
            {t("eyebrow")}
          </>
        }
        title={t("title")}
        subtitle={t("subtitle")}
        action={
          <NewCuratedSourceButton
            availableCollections={availableCollections}
            embeddingModels={modelOptions.models}
            defaultEmbeddingModelId={modelOptions.defaultId}
          />
        }
      />

      <SourceViewSwitcher active="curated" counts={viewCounts} />

      <Callout icon={<NotebookPen strokeWidth={1.75} />} title={t("whenTitle")}>
        {t("whenBody")}
      </Callout>

      {sources.length === 0 ? (
        <EmptyState
          icon={<NotebookPen className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
          primaryAction={
            <NewCuratedSourceButton
              availableCollections={availableCollections}
              embeddingModels={modelOptions.models}
              defaultEmbeddingModelId={modelOptions.defaultId}
            />
          }
        />
      ) : (
        <div>
          <ListFilterControls
            query={query}
            searchLabel={t("searchLabel")}
            searchPlaceholder={t("searchPlaceholder")}
            resetLabel={t("reset")}
            emptyLabel={tCommon("noMatches")}
            facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
            resultSummary={t("filterResults", {
              count: rows.length,
              total: allRows.length,
              docs: filteredDocs,
            })}
            filters={[
              {
                name: "collection",
                label: t("collectionLabel"),
                value: collectionFilter,
                options: [{ value: "all", label: t("allCollections") }, ...collectionOptions],
              },
            ]}
            sort={{
              value: sortValue,
              label: tSort("label"),
              options: [
                { value: "lastEdited", label: tSort("options.lastEdited") },
                { value: "newest", label: tSort("options.newest") },
                { value: "nameAsc", label: tSort("options.nameAsc") },
                { value: "documents", label: tSort("options.documents") },
              ],
            }}
          />

          {rows.length > 0 ? (
            <CuratedList rows={pageRows} />
          ) : (
            <p className="text-muted-foreground rounded-lg border border-dashed px-4 py-10 text-center text-sm">
              {t("searchEmpty")}
            </p>
          )}

          <ListPagination
            pathname="/sources/curated"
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
