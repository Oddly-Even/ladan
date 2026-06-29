import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Library } from "lucide-react";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { listEmbeddingModelOptions } from "@/lib/providers/embedding-models";
import { collectionHealthSummaries } from "@/lib/health/aggregates";
import { countMcpServersForCollections } from "@/lib/mcp/mcp-servers";
import { loadCreators } from "@/lib/audit/creators";
import { getSession } from "@/lib/auth/session";
import { byDate, byNumber, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Link } from "@/i18n/navigation";
import { NewCollectionDialog } from "../new-collection-dialog";
import { GoalFunnelSplitButton } from "../_components/goal-funnel/goal-funnel-split-button";
import { CollectionsList } from "./collections-list";
import { type CollectionTableRow } from "./collections-table";
import { ListFilterControls } from "../_components/list-filter-controls";
import { ListPagination } from "../_components/list-pagination";
import { resourceTagFilterOptions } from "../_components/resource-tag-badges";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 10;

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

const DEFAULT_SORT = "nameAsc";
const SORT_VALUES = new Set(["nameAsc", "newest", "contentSize"]);

type CollectionRow = {
  collection: { id: string; name: string; createdAt: Date; sourceCount: number; fileCount: number };
};
const SORT_OPTIONS: SortOption<CollectionRow>[] = [
  {
    value: "nameAsc",
    compare: thenBy(
      byString((r) => r.collection.name),
      byString((r) => r.collection.id),
    ),
  },
  {
    value: "newest",
    compare: thenBy(
      byDate((r) => r.collection.createdAt, "desc"),
      byString((r) => r.collection.id),
    ),
  },
  {
    value: "contentSize",
    compare: thenBy(
      byNumber((r) => r.collection.sourceCount + r.collection.fileCount, "desc"),
      byString((r) => r.collection.id),
    ),
  },
];

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Collections");
  return { title: t("metaTitle") };
}

export default async function CollectionsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const [collections, modelOptions, t, tTags, tCommon] = await Promise.all([
    listCollectionsWithStats(),
    listEmbeddingModelOptions(),
    getTranslations("Collections"),
    getTranslations("ResourceTags"),
    getTranslations("Common"),
  ]);
  const tSort = await getTranslations("Sort");

  const models = modelOptions.models;
  const defaultEmbeddingModelId = modelOptions.defaultId;
  const modelsWithProvider = models;
  const healthByCollection = await collectionHealthSummaries(collections.map((c) => c.id));
  const mcpCountByCollection = await countMcpServersForCollections(collections);
  const modelIds = new Set(["all", ...models.map((model) => model.id)]);
  const query = firstParam(params.q);
  const modelFilter = option(firstParam(params.model), modelIds);
  const exposureFilter = option(
    firstParam(params.exposure),
    new Set(["all", "exposed", "private"]),
  );
  const statusFilter = option(firstParam(params.status), new Set(["all", "attention", "empty"]));
  const ownerFilter = option(firstParam(params.owner), new Set(["all", "operator", "external"]));
  const tagOptions = resourceTagFilterOptions(
    collections.flatMap((collection) => collection.tags),
    t("filters.allTags"),
    tTags,
  );
  const tagFilter = option(
    firstParam(params.tag),
    new Set(tagOptions.map((tagOption) => tagOption.value)),
  );
  const requestedPage = positiveInt(firstParam(params.page));
  const sortValue = SORT_VALUES.has(firstParam(params.sort))
    ? firstParam(params.sort)
    : DEFAULT_SORT;

  const rows = collections.map((collection) => ({
    collection,
    needAttention: healthByCollection.get(collection.id)?.needAttention ?? 0,
    mcpServerCount: mcpCountByCollection.get(collection.id) ?? 0,
  }));

  const normalizedQuery = query.trim().toLowerCase();
  const filteredRows = rows.filter(({ collection, needAttention, mcpServerCount }) => {
    if (normalizedQuery) {
      const haystack = [collection.name, collection.slug, collection.modelName, collection.modelId]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(normalizedQuery)) return false;
    }
    if (modelFilter !== "all" && collection.embeddingModelId !== modelFilter) return false;
    if (exposureFilter === "exposed" && mcpServerCount === 0) return false;
    if (exposureFilter === "private" && mcpServerCount > 0) return false;
    if (statusFilter === "attention" && needAttention === 0) return false;
    if (statusFilter === "empty" && collection.sourceCount + collection.fileCount > 0) return false;
    if (ownerFilter === "operator" && collection.externallyManaged) return false;
    if (ownerFilter === "external" && !collection.externallyManaged) return false;
    if (tagFilter !== "all" && !collection.tags.some((tag) => tag.key === tagFilter)) return false;
    return true;
  });
  const sortedRows = sortRows(filteredRows, SORT_OPTIONS, sortValue, DEFAULT_SORT);
  const pageCount = Math.max(1, Math.ceil(sortedRows.length / PAGE_SIZE));
  const currentPage = Math.min(requestedPage, pageCount);
  const pageSlice = sortedRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  // Creator attribution, derived from the audit log, only for the visible page
  // (allRows backs select-all and needs ids, not display).
  const session = await getSession();
  const creators = await loadCreators(
    "collection",
    pageSlice.map(({ collection }) => collection.id),
  );
  const toTableRow = (
    { collection: c, needAttention, mcpServerCount }: (typeof sortedRows)[number],
    withCreator: boolean,
  ): CollectionTableRow => {
    const createdBy = withCreator ? (creators.get(c.id) ?? null) : null;
    return {
      id: c.id,
      slug: c.slug,
      name: c.name,
      modelName: c.modelName,
      dim: c.dim,
      sourceCount: c.sourceCount,
      fileCount: c.fileCount,
      mcpServerCount,
      lastCrawlStartedAt: c.lastCrawlStartedAt ? c.lastCrawlStartedAt.toISOString() : null,
      createdAt: c.createdAt.toISOString(),
      createdBy,
      createdByIsSelf:
        !!createdBy && createdBy.kind === "operator" && createdBy.ref === session?.userId,
      tags: c.tags,
      needAttention,
    };
  };
  const pageRows = pageSlice.map((r) => toTableRow(r, true));
  const allRows = sortedRows.map((r) => toTableRow(r, false));
  const paginationParams = new URLSearchParams();
  for (const key of ["q", "model", "exposure", "status", "owner", "tag", "sort"] as const) {
    const value = firstParam(params[key]);
    if (value && value !== "all") paginationParams.set(key, value);
  }

  return (
    <div>
      <PageHeader
        title={t("header.title")}
        subtitle={t("header.subtitle")}
        action={
          <GoalFunnelSplitButton>
            <NewCollectionDialog
              availableModels={modelsWithProvider}
              defaultEmbeddingModelId={defaultEmbeddingModelId}
            />
          </GoalFunnelSplitButton>
        }
      />

      {collections.length === 0 ? (
        <EmptyState
          icon={<Library className="size-5" strokeWidth={1.5} />}
          title={t("empty.title")}
          description={t("empty.description")}
          primaryAction={
            <GoalFunnelSplitButton>
              <NewCollectionDialog
                availableModels={modelsWithProvider}
                defaultEmbeddingModelId={defaultEmbeddingModelId}
              />
            </GoalFunnelSplitButton>
          }
          secondaryAction={
            models.length === 0 ? (
              <Link
                href="/providers"
                className="text-muted-foreground text-[13px] underline-offset-4 hover:underline"
              >
                {t("empty.setUpEmbeddingModel")} →
              </Link>
            ) : null
          }
        />
      ) : (
        <>
          <ListFilterControls
            query={query}
            searchLabel={t("filters.searchLabel")}
            searchPlaceholder={t("filters.searchPlaceholder")}
            resetLabel={t("filters.reset")}
            emptyLabel={tCommon("noMatches")}
            facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
            resultSummary={t("filters.results", {
              count: filteredRows.length,
              total: collections.length,
            })}
            filters={[
              {
                name: "model",
                label: t("filters.modelLabel"),
                value: modelFilter,
                options: [
                  { value: "all", label: t("filters.allModels") },
                  ...models.map((model) => ({ value: model.id, label: model.name })),
                ],
              },
              {
                name: "exposure",
                label: t("filters.exposureLabel"),
                value: exposureFilter,
                options: [
                  { value: "all", label: t("filters.allExposure") },
                  { value: "exposed", label: t("filters.exposed") },
                  { value: "private", label: t("filters.private") },
                ],
              },
              {
                name: "status",
                label: t("filters.statusLabel"),
                value: statusFilter,
                options: [
                  { value: "all", label: t("filters.allStatus") },
                  { value: "attention", label: t("filters.needsAttention") },
                  { value: "empty", label: t("filters.empty") },
                ],
              },
              {
                name: "owner",
                label: t("filters.ownerLabel"),
                value: ownerFilter,
                options: [
                  { value: "all", label: t("filters.allOwners") },
                  { value: "operator", label: t("filters.operatorOwned") },
                  { value: "external", label: t("filters.externallyManaged") },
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
                { value: "nameAsc", label: tSort("options.nameAsc") },
                { value: "newest", label: tSort("options.newest") },
                { value: "contentSize", label: tSort("options.contentSize") },
              ],
            }}
          />

          {pageRows.length > 0 ? (
            <CollectionsList rows={pageRows} allRows={allRows} />
          ) : (
            <EmptyState
              icon={<Library className="size-5" strokeWidth={1.5} />}
              title={t("filters.emptyTitle")}
              description={t("filters.emptyDescription")}
            />
          )}

          <ListPagination
            pathname="/collections"
            searchParams={paginationParams}
            currentPage={currentPage}
            pageCount={pageCount}
            labels={{
              previous: t("pagination.previous"),
              next: t("pagination.next"),
              page: (page) => t("pagination.page", { page }),
            }}
          />
        </>
      )}
    </div>
  );
}
