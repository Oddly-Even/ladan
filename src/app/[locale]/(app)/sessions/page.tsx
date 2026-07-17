import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Footprints } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { authorize, requireCan } from "@/lib/auth/authz";
import { getSession } from "@/lib/auth/session";
import { recordAudit } from "@/lib/audit/recorder";
import { loadConfig } from "@/lib/config";
import { listSessionGrants, listSessions, type SessionPeriod } from "@/lib/sessions/queries";
import { listServices } from "@/lib/services/store";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { SessionList } from "./_components/session-list";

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

function option(value: string, allowed: Set<string>): string {
  return allowed.has(value) ? value : "all";
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Sessions");
  return { title: t("metaTitle"), description: t("subtitle") };
}

export default async function SessionsPage({ searchParams }: { searchParams: SearchParams }) {
  if (!loadConfig().SESSION_VIEWER_ENABLED) notFound();
  await requireCan("read", "AuditLog");

  const params = await searchParams;
  const [t, tCommon, grants, services, { ability }] = await Promise.all([
    getTranslations("Sessions"),
    getTranslations("Common"),
    listSessionGrants(),
    listServices(),
    authorize(),
  ]);
  // The raw grant filter/link is a technical (/api-keys) affordance — only
  // operators who can actually open that page get it; everyone else navigates
  // by service.
  const showGrantLinks = ability.can("manage", "ApiKey");

  const query = firstParam(params.q);
  const periodFilter = option(
    firstParam(params.period),
    new Set(["all", "24h", "7d", "30d"]),
  ) as SessionPeriod;
  const grantIds = new Set(grants.map((g) => g.id));
  const grantParam = firstParam(params.grant);
  const grantFilter = showGrantLinks && grantIds.has(grantParam) ? grantParam : "all";
  const serviceOptions = services.filter((s) => s.channelCount > 0);
  const serviceParam = firstParam(params.service);
  const serviceFilter = serviceOptions.some((s) => s.slug === serviceParam) ? serviceParam : "all";
  const serviceId = serviceOptions.find((s) => s.slug === serviceFilter)?.id;
  const requestedPage = positiveInt(firstParam(params.page));

  const { rows, total } = await listSessions(
    {
      q: query || undefined,
      period: periodFilter,
      grantId: grantFilter === "all" ? undefined : grantFilter,
      serviceId,
    },
    { page: requestedPage, pageSize: PAGE_SIZE },
  );
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(requestedPage, pageCount);

  // Viewing redacted citizen questions is itself an audited event, attributed to
  // the operator. Fire-and-forget (recordAudit is fail-open).
  const session = await getSession();
  await recordAudit({
    action: "admin.sessions.view",
    actorKind: "operator",
    actorRef: session?.userId ?? null,
    params: {
      q: query || undefined,
      period: periodFilter,
      grant: grantFilter,
      service: serviceFilter,
      page: currentPage,
    },
    result: "ok",
  });

  const paginationParams = new URLSearchParams();
  for (const key of ["q", "period", "grant", "service"] as const) {
    const value = firstParam(params[key]);
    if (value && value !== "all") paginationParams.set(key, value);
  }

  return (
    <div className="grid gap-4">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      <ListFilterControls
        query={query}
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
                  label: t("filters.serviceLabel"),
                  value: serviceFilter,
                  options: [
                    { value: "all", label: t("filters.allServices") },
                    ...serviceOptions.map((s) => ({ value: s.slug, label: s.name })),
                  ],
                },
              ]
            : []),
          ...(showGrantLinks
            ? [
                {
                  name: "grant",
                  label: t("filters.grantLabel"),
                  value: grantFilter,
                  options: [
                    { value: "all", label: t("filters.allGrants") },
                    ...grants.map((g) => ({ value: g.id, label: g.name })),
                  ],
                },
              ]
            : []),
          {
            name: "period",
            label: t("filters.periodLabel"),
            value: periodFilter,
            options: [
              { value: "all", label: t("filters.allPeriods") },
              { value: "24h", label: t("filters.period24h") },
              { value: "7d", label: t("filters.period7d") },
              { value: "30d", label: t("filters.period30d") },
            ],
          },
        ]}
      />

      {rows.length > 0 ? (
        <SessionList rows={rows} showGrant showGrantLinks={showGrantLinks} showService />
      ) : (
        <EmptyState
          icon={<Footprints className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
        />
      )}

      <ListPagination
        pathname="/sessions"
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
  );
}
