import type { Metadata } from "next";
import { MessageSquareText } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { requireCan } from "@/lib/auth/authz";
import { isQueryTrackingEnabled } from "@/lib/analytics/query-tracking";
import { listQuerySignals, type QuerySignalToolKind } from "@/lib/analytics/query-signal";
import { mapServicesByGrantIds } from "@/lib/services/relations";
import { listServices } from "@/lib/services/store";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { QueriesTable, type QuerySignalRowView } from "./queries-table";
import { TrackingOffNotice } from "../tracking-off-notice";
import { InsightsTabs } from "../insights-tabs";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

const TOOL_KINDS = [
  "search_knowledge",
  "overview",
  "deep_research",
  "file_workbench_qa",
] as const satisfies readonly QuerySignalToolKind[];

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Insights.queries");
  return { title: t("metaTitle") };
}

export default async function InsightsQueriesPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  await requireCan("read", "Insights");
  const params = await searchParams;

  const toolParam = firstParam(params.tool);
  const toolKind = (TOOL_KINDS as readonly string[]).includes(toolParam)
    ? (toolParam as QuerySignalToolKind)
    : undefined;
  const queryFilter = firstParam(params.q).trim();
  const requestedPage = Math.max(Number.parseInt(firstParam(params.page), 10) || 1, 1);

  // `?service=<slug>` — the shared evidence-filter convention.
  const services = await listServices();
  const serviceOptions = services.filter((s) => s.channelCount > 0);
  const serviceParam = firstParam(params.service);
  const serviceSlug = serviceOptions.some((s) => s.slug === serviceParam) ? serviceParam : "all";
  const serviceId = serviceOptions.find((s) => s.slug === serviceSlug)?.id;

  const [{ items, total }, trackingEnabled, t, tIndex, tCommon, format] = await Promise.all([
    listQuerySignals({
      toolKind,
      q: queryFilter || undefined,
      serviceId,
      limit: PAGE_SIZE,
      offset: (requestedPage - 1) * PAGE_SIZE,
    }),
    isQueryTrackingEnabled(),
    getTranslations("Insights.queries"),
    getTranslations("Insights.index"),
    getTranslations("Common"),
    getFormatter(),
  ]);

  const serviceByGrant = await mapServicesByGrantIds(
    items.flatMap((r) => (r.apiKeyId ? [r.apiKeyId] : [])),
  );

  const rows: QuerySignalRowView[] = items.map((r) => ({
    id: r.id,
    ts: format.dateTime(r.ts, {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }),
    toolKind: r.toolKind,
    queryText: r.queryText,
    hitCount: r.hitCount,
    topScore: r.topScore !== null ? r.topScore.toFixed(2) : null,
    groundedness: r.groundedness !== null ? r.groundedness.toFixed(2) : null,
    result: r.result,
    retrieved:
      r.retrieved?.map((s) => ({
        title: s.title,
        sourceUrl: s.sourceUrl,
        score: s.score !== null ? s.score.toFixed(2) : null,
      })) ?? null,
    service: (() => {
      const owner = r.apiKeyId ? serviceByGrant.get(r.apiKeyId) : undefined;
      return owner
        ? { id: owner.id, slug: owner.slug, name: owner.name, archived: owner.archived }
        : null;
    })(),
  }));

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const paginationParams = new URLSearchParams();
  if (toolKind) paginationParams.set("tool", toolKind);
  if (queryFilter) paginationParams.set("q", queryFilter);
  if (serviceId) paginationParams.set("service", serviceSlug);

  const filtered = Boolean(queryFilter || toolKind || serviceId);

  return (
    <div>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      <InsightsTabs />

      {!trackingEnabled ? <TrackingOffNotice /> : null}

      {rows.length === 0 && !filtered ? (
        <EmptyState
          icon={<MessageSquareText className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
        />
      ) : (
        <>
          <ListFilterControls
            query={queryFilter}
            searchLabel={t("filters.searchLabel")}
            searchPlaceholder={t("filters.searchPlaceholder")}
            resetLabel={t("filters.reset")}
            emptyLabel={tCommon("noMatches")}
            facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
            resultSummary={t("filters.results", { count: total })}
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
                name: "tool",
                label: t("filters.tool"),
                value: toolKind ?? "all",
                options: [
                  { value: "all", label: t("filters.toolAll") },
                  ...TOOL_KINDS.map((kind) => ({ value: kind, label: kind })),
                ],
              },
            ]}
          />
          {rows.length === 0 ? (
            <p className="text-muted-foreground py-8 text-center text-[13px]">
              {tCommon("noMatches")}
            </p>
          ) : (
            <>
              <QueriesTable rows={rows} />
              <ListPagination
                pathname="/insights/queries"
                searchParams={paginationParams}
                currentPage={Math.min(requestedPage, pageCount)}
                pageCount={pageCount}
                labels={{
                  previous: tIndex("pagination.previous"),
                  next: tIndex("pagination.next"),
                  page: (page) => tIndex("pagination.page", { page }),
                }}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}
