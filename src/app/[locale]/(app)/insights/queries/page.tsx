import type { Metadata } from "next";
import { MessageSquareText } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { requireCan } from "@/lib/auth/authz";
import { listQuerySignals, type QuerySignalToolKind } from "@/lib/analytics/query-signal";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { QueriesTable, type QuerySignalRowView } from "./queries-table";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

const TOOL_KINDS = new Set<QuerySignalToolKind>([
  "search_knowledge",
  "overview",
  "deep_research",
  "file_workbench_qa",
]);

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
  const toolKind = TOOL_KINDS.has(toolParam as QuerySignalToolKind)
    ? (toolParam as QuerySignalToolKind)
    : undefined;
  const queryFilter = firstParam(params.q).trim();
  const requestedPage = Math.max(Number.parseInt(firstParam(params.page), 10) || 1, 1);

  const [{ items, total }, t, tIndex, format] = await Promise.all([
    listQuerySignals({
      toolKind,
      q: queryFilter || undefined,
      limit: PAGE_SIZE,
      offset: (requestedPage - 1) * PAGE_SIZE,
    }),
    getTranslations("Insights.queries"),
    getTranslations("Insights.index"),
    getFormatter(),
  ]);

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
  }));

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const paginationParams = new URLSearchParams();
  if (toolKind) paginationParams.set("tool", toolKind);
  if (queryFilter) paginationParams.set("q", queryFilter);

  const clearFilterHref = toolKind ? `/insights/queries?tool=${toolKind}` : "/insights/queries";

  return (
    <div>
      <PageHeader
        backHref="/insights"
        backLabel={tIndex("title")}
        title={t("title")}
        subtitle={t("subtitle")}
      />

      {queryFilter ? (
        <div className="border-border bg-muted/40 mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-3 py-2 text-[13px]">
          <span className="text-muted-foreground">{t("filter.activeLabel")}</span>
          <span className="text-foreground font-medium">“{queryFilter}”</span>
          <span aria-hidden className="text-muted-foreground">
            ·
          </span>
          <Link
            href={clearFilterHref}
            className="text-brand hover:text-brand-strong focus-visible:ring-brand-ring rounded-sm font-medium outline-none focus-visible:ring-2"
          >
            {t("filter.clear")}
          </Link>
        </div>
      ) : null}

      {rows.length === 0 ? (
        <EmptyState
          icon={<MessageSquareText className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
        />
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
    </div>
  );
}
