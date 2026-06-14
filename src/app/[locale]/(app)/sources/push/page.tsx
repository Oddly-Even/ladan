import type { Metadata } from "next";
import type { ComponentType } from "react";
import { CheckCircle2, Clock, Webhook, XCircle } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { listAllDataSources } from "@/lib/data-sources/data-sources";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { currentDomainScope } from "@/lib/auth/authz";
import { listEmbeddingModelOptions } from "@/lib/providers/embedding-models";
import { byDate, byNumber, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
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
  const scope = await currentDomainScope();
  const [sources, collections, modelOptions, t, tSort, tCommon, format] = await Promise.all([
    listAllDataSources(scope),
    listCollectionsWithStats(scope),
    listEmbeddingModelOptions(),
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

      <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <SummaryCard
          icon={Webhook}
          label={t("summary.sources")}
          value={format.number(pushSources.length)}
          detail={t("summary.sourcesDetail")}
        />
        <SummaryCard
          icon={Clock}
          label={t("summary.pending")}
          value={format.number(totals.pending)}
          detail={t("summary.pendingDetail")}
        />
        <SummaryCard
          icon={CheckCircle2}
          label={t("summary.ready")}
          value={format.number(totals.ready)}
          detail={t("summary.readyDetail")}
        />
        <SummaryCard
          icon={XCircle}
          label={t("summary.failed")}
          value={format.number(totals.failed)}
          detail={t("summary.failedDetail")}
        />
      </section>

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

function SummaryCard({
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
    <Card className="grid h-full gap-3 p-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-muted-foreground text-[12px]">{label}</span>
        <Icon className="text-muted-foreground size-4" strokeWidth={1.75} />
      </div>
      <div>
        <div className="text-foreground text-2xl font-medium tracking-tight">{value}</div>
        <p className="text-muted-foreground mt-1 text-[12px]">{detail}</p>
      </div>
    </Card>
  );
}
