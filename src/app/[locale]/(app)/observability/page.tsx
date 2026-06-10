import type { Metadata } from "next";
import { Activity, ScrollText } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { requireCan } from "@/lib/auth/authz";
import {
  distinctOtelServices,
  listOtelLogs,
  listOtelTraces,
  severityBucket,
  type OtelPeriod,
  type OtelSeverity,
} from "@/lib/otel/store";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { LogsTable, type LogTableRow } from "./logs-table";
import { TracesTable, type TraceTableRow } from "./traces-table";
import { ViewTabs } from "./view-tabs";

export const dynamic = "force-dynamic";

const LOGS_PAGE_SIZE = 50;
const TRACES_PAGE_SIZE = 25;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function positiveInt(value: string, fallback = 1): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function option<T extends string>(value: string, allowed: readonly T[]): T | undefined {
  return (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Observability");
  return { title: t("metaTitle"), description: t("subtitle") };
}

export default async function ObservabilityPage({ searchParams }: { searchParams: SearchParams }) {
  await requireCan("read", "Health");
  const params = await searchParams;
  const [t, tCommon, services] = await Promise.all([
    getTranslations("Observability"),
    getTranslations("Common"),
    distinctOtelServices(),
  ]);

  const view = firstParam(params.view) === "traces" ? ("traces" as const) : ("logs" as const);
  const query = firstParam(params.q);
  const service = services.includes(firstParam(params.service))
    ? firstParam(params.service)
    : undefined;
  const period = option<OtelPeriod>(firstParam(params.period), ["1h", "24h", "7d", "all"]) ?? "all";
  const requestedPage = positiveInt(firstParam(params.page));

  const serviceFilter = {
    name: "service",
    label: t("filters.serviceLabel"),
    value: service ?? "all",
    options: [
      { value: "all", label: t("filters.allServices") },
      ...services.map((s) => ({ value: s, label: s })),
    ],
  };
  const periodFilter = {
    name: "period",
    label: t("filters.periodLabel"),
    value: period,
    options: [
      { value: "all", label: t("filters.allPeriods") },
      { value: "1h", label: t("filters.period1h") },
      { value: "24h", label: t("filters.period24h") },
      { value: "7d", label: t("filters.period7d") },
    ],
  };
  const paginationParams = new URLSearchParams();
  if (view === "traces") paginationParams.set("view", "traces");
  for (const key of ["q", "severity", "status", "service", "period"] as const) {
    const value = firstParam(params[key]);
    if (value && value !== "all") paginationParams.set(key, value);
  }

  if (view === "logs") {
    const severity = option<OtelSeverity>(firstParam(params.severity), [
      "debug",
      "info",
      "warn",
      "error",
    ]);
    const { rows, total } = await listOtelLogs(
      { q: query || undefined, severity, service, period },
      { page: requestedPage, pageSize: LOGS_PAGE_SIZE },
    );
    const pageCount = Math.max(1, Math.ceil(total / LOGS_PAGE_SIZE));
    const tableRows: LogTableRow[] = rows.map((r) => ({
      ...r,
      severity: severityBucket(r.severityNumber),
    }));

    return (
      <div className="grid gap-4">
        <PageHeader title={t("title")} subtitle={t("subtitle")} />
        <ViewTabs view={view} />
        <ListFilterControls
          query={query}
          searchLabel={t("logs.filters.searchLabel")}
          searchPlaceholder={t("logs.filters.searchPlaceholder")}
          resetLabel={t("filters.reset")}
          emptyLabel={tCommon("noMatches")}
          facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
          resultSummary={t("logs.filters.results", { count: total })}
          filters={[
            {
              name: "severity",
              label: t("logs.filters.severityLabel"),
              value: severity ?? "all",
              options: [
                { value: "all", label: t("logs.filters.allSeverities") },
                { value: "error", label: t("severity.error") },
                { value: "warn", label: t("severity.warn") },
                { value: "info", label: t("severity.info") },
                { value: "debug", label: t("severity.debug") },
              ],
            },
            serviceFilter,
            periodFilter,
          ]}
        />
        {tableRows.length > 0 ? (
          <LogsTable rows={tableRows} />
        ) : (
          <EmptyState
            icon={<ScrollText className="size-5" strokeWidth={1.5} />}
            title={t("logs.emptyTitle")}
            description={t("logs.emptyDescription")}
          />
        )}
        <ListPagination
          pathname="/observability"
          searchParams={paginationParams}
          currentPage={Math.min(requestedPage, pageCount)}
          pageCount={pageCount}
          labels={{
            previous: t("pagination.previous"),
            next: t("pagination.next"),
            page: (page) => t("pagination.page", { page }),
          }}
        />
      </div>
    );
  }

  const status = option<"ok" | "error">(firstParam(params.status), ["ok", "error"]);
  const { rows, total } = await listOtelTraces(
    { q: query || undefined, status, service, period },
    { page: requestedPage, pageSize: TRACES_PAGE_SIZE },
  );
  const pageCount = Math.max(1, Math.ceil(total / TRACES_PAGE_SIZE));
  const tableRows: TraceTableRow[] = rows;

  return (
    <div className="grid gap-4">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      <ViewTabs view={view} />
      <ListFilterControls
        query={query}
        searchLabel={t("traces.filters.searchLabel")}
        searchPlaceholder={t("traces.filters.searchPlaceholder")}
        resetLabel={t("filters.reset")}
        emptyLabel={tCommon("noMatches")}
        facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
        resultSummary={t("traces.filters.results", { count: total })}
        filters={[
          {
            name: "status",
            label: t("traces.filters.statusLabel"),
            value: status ?? "all",
            options: [
              { value: "all", label: t("traces.filters.allStatuses") },
              { value: "error", label: t("status.error") },
              { value: "ok", label: t("status.ok") },
            ],
          },
          serviceFilter,
          periodFilter,
        ]}
      />
      {tableRows.length > 0 ? (
        <TracesTable rows={tableRows} />
      ) : (
        <EmptyState
          icon={<Activity className="size-5" strokeWidth={1.5} />}
          title={t("traces.emptyTitle")}
          description={t("traces.emptyDescription")}
        />
      )}
      <ListPagination
        pathname="/observability"
        searchParams={paginationParams}
        currentPage={Math.min(requestedPage, pageCount)}
        pageCount={pageCount}
        labels={{
          previous: t("pagination.previous"),
          next: t("pagination.next"),
          page: (page) => t("pagination.page", { page }),
        }}
      />
    </div>
  );
}
