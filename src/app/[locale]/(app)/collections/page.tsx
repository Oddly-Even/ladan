import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Library } from "lucide-react";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { listProviderCredentials } from "@/lib/providers/credentials";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import { collectionHealthSummaries } from "@/lib/health/aggregates";
import { listMcpServersForCollection } from "@/lib/mcp/mcp-servers";
import { byDate, byNumber, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Link } from "@/i18n/navigation";
import { NewCollectionDialog } from "../new-collection-dialog";
import { CollectionCard } from "../_components/collection-card";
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
  const [collections, models, credentials, t, tTags, tCommon] = await Promise.all([
    listCollectionsWithStats(),
    listEmbeddingModels(),
    listProviderCredentials(),
    getTranslations("Collections"),
    getTranslations("ResourceTags"),
    getTranslations("Common"),
  ]);
  const tSort = await getTranslations("Sort");

  const credentialLabels = new Map(credentials.map((c) => [c.id, c.label]));
  const defaultEmbeddingModelId = models.find((m) => m.isDefault)?.id;
  const modelsWithProvider = models.map((m) => ({
    id: m.id,
    name: m.name,
    providerLabel: credentialLabels.get(m.providerCredentialId) ?? "Unknown",
  }));
  const healthByCollection = await collectionHealthSummaries(collections.map((c) => c.id));
  const mcpCountByCollection = new Map(
    await Promise.all(
      collections.map(
        async (c) => [c.id, (await listMcpServersForCollection(c.id, c.slug)).length] as const,
      ),
    ),
  );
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
  const pageRows = sortedRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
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
          <NewCollectionDialog
            availableModels={modelsWithProvider}
            defaultEmbeddingModelId={defaultEmbeddingModelId}
          />
        }
      />

      {collections.length === 0 ? (
        <EmptyState
          icon={<Library className="size-5" strokeWidth={1.5} />}
          title={t("empty.title")}
          description={t("empty.description")}
          primaryAction={
            <NewCollectionDialog
              availableModels={modelsWithProvider}
              defaultEmbeddingModelId={defaultEmbeddingModelId}
            />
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
            key={`${query}|${modelFilter}|${exposureFilter}|${statusFilter}|${ownerFilter}|${tagFilter}|${sortValue}`}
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
            <div className="grid gap-3">
              {pageRows.map(({ collection: c, needAttention, mcpServerCount }) => (
                <CollectionCard
                  key={c.id}
                  collection={c}
                  needAttention={needAttention}
                  mcpServerCount={mcpServerCount}
                />
              ))}
            </div>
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
