import type { Metadata } from "next";
import { Lightbulb } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { requireCan } from "@/lib/auth/authz";
import { isQueryTrackingEnabled } from "@/lib/analytics/query-tracking";
import { listGapClusters, type GapStatus } from "@/lib/analytics/gap-clusters";
import { mapServicesByCollectionIds } from "@/lib/services/relations";
import { listServiceCollectionIds, listServices } from "@/lib/services/store";
import { byDate, byNumber, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { GapClustersTable, type GapClusterRowView } from "./gap-clusters-table";
import { TrackingOffNotice } from "./tracking-off-notice";
import { InsightsTabs } from "./insights-tabs";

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

const DEFAULT_SORT = "count";
const SORT_VALUES = new Set(["count", "recent", "theme"]);

// Triage order: open gaps need attention, so they always sort ahead of
// addressed/dismissed regardless of the secondary key.
const STATUS_RANK: Record<GapStatus, number> = { open: 0, addressed: 1, dismissed: 2 };

const SORT_OPTIONS: SortOption<GapClusterRowView>[] = [
  {
    value: "count",
    compare: thenBy(
      byNumber((r) => STATUS_RANK[r.status], "asc"),
      byNumber((r) => r.queryCount, "desc"),
      byString((r) => r.id),
    ),
  },
  {
    value: "recent",
    compare: thenBy(
      byDate((r) => r.lastSeen, "desc"),
      byString((r) => r.id),
    ),
  },
  {
    value: "theme",
    compare: thenBy(
      byString((r) => r.themeLabel),
      byString((r) => r.id),
    ),
  },
];

const STATUS_VALUES = new Set<GapStatus>(["open", "addressed", "dismissed"]);

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Insights.index");
  return { title: t("metaTitle") };
}

export default async function InsightsPage({ searchParams }: { searchParams: SearchParams }) {
  await requireCan("read", "Insights");
  const params = await searchParams;

  const statusParam = firstParam(params.status);
  const status = STATUS_VALUES.has(statusParam as GapStatus)
    ? (statusParam as GapStatus)
    : undefined;

  // `?service=<slug>` — the shared evidence-filter convention. Gaps are
  // collection-owned, so the service filter resolves to its attached spaces.
  const services = await listServices();
  const serviceOptions = services.filter((s) => s.collectionCount > 0);
  const serviceParam = firstParam(params.service);
  const serviceSlug = serviceOptions.some((s) => s.slug === serviceParam) ? serviceParam : "all";
  const serviceId = serviceOptions.find((s) => s.slug === serviceSlug)?.id;
  const serviceCollectionIds = serviceId ? await listServiceCollectionIds(serviceId) : undefined;

  const [clusters, trackingEnabled, t, tSort, tCommon] = await Promise.all([
    listGapClusters({ status, collectionIds: serviceCollectionIds }),
    isQueryTrackingEnabled(),
    getTranslations("Insights.index"),
    getTranslations("Sort"),
    getTranslations("Common"),
  ]);

  // Gaps stay collection-owned; every service consuming the collection is an
  // affected party, never a singular invented owner.
  const servicesByCollection = await mapServicesByCollectionIds(
    clusters.flatMap((c) => (c.collectionId ? [c.collectionId] : [])),
  );
  const allRows: GapClusterRowView[] = clusters.map((c) => ({
    id: c.id,
    status: c.status,
    themeLabel: c.themeLabel,
    suggestedAction: c.suggestedAction,
    collectionName: c.collectionName,
    collectionSlug: c.collectionSlug,
    queryCount: c.queryCount,
    signalKinds: c.signalKinds,
    exampleQueries: c.exampleQueries,
    appliedRemediations: c.appliedRemediations,
    lastSeen: c.lastSeen.toISOString(),
    services: c.collectionId ? (servicesByCollection.get(c.collectionId) ?? []) : [],
  }));

  const query = firstParam(params.q);
  const sortValue = SORT_VALUES.has(firstParam(params.sort))
    ? firstParam(params.sort)
    : DEFAULT_SORT;
  const normalizedQuery = query.trim().toLowerCase();
  const rows = sortRows(
    allRows.filter((r) => {
      if (!normalizedQuery) return true;
      return `${r.themeLabel} ${r.suggestedAction} ${r.exampleQueries.join(" ")}`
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
  // `insight` rides along so paging doesn't slam the open drawer shut.
  for (const key of ["q", "sort", "status", "insight"] as const) {
    const value = firstParam(params[key]);
    if (value) paginationParams.set(key, value);
  }
  if (serviceId) paginationParams.set("service", serviceSlug);

  const openCount = allRows.filter((r) => r.status === "open").length;

  // `?insight=<id>` deep-links the detail drawer open (survives reload, shareable).
  const initialInsightId = firstParam(params.insight) || null;

  return (
    <div>
      <PageHeader
        title={t("title")}
        subtitle={
          openCount > 0
            ? `${t("subtitle")} · ${t("openCount", { count: openCount })}`
            : t("subtitle")
        }
      />

      <InsightsTabs />

      {!trackingEnabled ? <TrackingOffNotice /> : null}

      {clusters.length === 0 && !status && !normalizedQuery && !serviceId ? (
        <EmptyState
          icon={<Lightbulb className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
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
            resultSummary={t("filters.results", { count: rows.length, total: allRows.length })}
            filters={[
              ...(serviceOptions.length > 0
                ? [
                    {
                      name: "service",
                      label: t("filters.service"),
                      value: serviceSlug,
                      options: [
                        { value: "all", label: t("filters.serviceAll") },
                        ...serviceOptions.map((s) => ({ value: s.slug, label: s.name })),
                      ],
                    },
                  ]
                : []),
              {
                name: "status",
                label: t("filters.status"),
                value: status ?? "all",
                options: [
                  { value: "all", label: t("status.all") },
                  { value: "open", label: t("status.open") },
                  { value: "addressed", label: t("status.addressed") },
                  { value: "dismissed", label: t("status.dismissed") },
                ],
              },
            ]}
            sort={{
              value: sortValue,
              label: tSort("label"),
              options: [
                { value: "count", label: t("sort.count") },
                { value: "recent", label: t("sort.recent") },
                { value: "theme", label: t("sort.theme") },
              ],
            }}
          />

          {rows.length > 0 ? (
            <GapClustersTable rows={pageRows} initialInsightId={initialInsightId} />
          ) : (
            <EmptyState
              icon={<Lightbulb className="size-5" strokeWidth={1.5} />}
              title={t("filters.emptyTitle")}
              description={t("filters.emptyDescription")}
            />
          )}

          <ListPagination
            pathname="/insights"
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
