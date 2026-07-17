import type { Metadata } from "next";
import { ScrollText } from "lucide-react";
import { inArray, or } from "drizzle-orm";
import { getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/db/client";
import { collection, mcpServer } from "@/lib/db/schema";
import { recordAudit } from "@/lib/audit/recorder";
import { getSession } from "@/lib/auth/session";
import {
  distinctAuditActions,
  listAuditRows,
  type AuditListFilter,
  type AuditOrder,
  type AuditPeriod,
} from "@/lib/audit/queries";
import { auditActorHref, auditTargetHref } from "@/lib/audit/resource-links";
import { resolveActors, actorKey } from "@/lib/audit/actor-resolve";
import { langfuseTraceUrl } from "@/lib/audit/trace-url";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { mapServicesByGrantIds } from "@/lib/services/relations";
import { AuditTable, type AuditTableRow } from "./audit-table";

export const dynamic = "force-dynamic";

/** Canonical UUID shape — used to route an audit `targetId` to the id vs. slug column. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Target types that have a humanized label in the `Audit.targetType` catalog. */
const LABELLED_TARGET_TYPES = new Set([
  "mcp_server",
  "mcp_server_tool",
  "collection",
  "crawl_source",
  "crawl_run",
  "data_source",
  "source_document",
  "uploaded_file",
  "staged_file",
  "user",
  "api_key",
  "provider_credential",
  "completion_model",
  "embedding_model",
  "rerank_model",
]);

const PAGE_SIZE = 25;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function allParams(value: string | string[] | undefined): string[] {
  if (Array.isArray(value)) return value;
  return value ? [value] : [];
}

function positiveInt(value: string, fallback = 1): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function option(value: string, allowed: Set<string>): string {
  return allowed.has(value) ? value : "all";
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Audit");
  return { title: t("metaTitle"), description: t("subtitle") };
}

export default async function AuditPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const [t, tCommon, tSort, actions] = await Promise.all([
    getTranslations("Audit"),
    getTranslations("Common"),
    getTranslations("Sort"),
    distinctAuditActions(),
  ]);

  const query = firstParam(params.q);
  const knownActions = new Set(actions);
  const actionFilters = allParams(params.action).filter((a) => knownActions.has(a));
  const resultFilter = option(firstParam(params.result), new Set(["all", "ok", "error"]));
  const periodFilter = option(
    firstParam(params.period),
    new Set(["all", "24h", "7d", "30d"]),
  ) as AuditPeriod;
  const requestedPage = positiveInt(firstParam(params.page));
  const order: AuditOrder = firstParam(params.sort) === "oldest" ? "oldest" : "newest";

  const filter: AuditListFilter = {
    q: query || undefined,
    action: actionFilters.length > 0 ? actionFilters : undefined,
    result: resultFilter === "all" ? undefined : (resultFilter as "ok" | "error"),
    period: periodFilter,
  };

  const { rows, total } = await listAuditRows(
    filter,
    { page: requestedPage, pageSize: PAGE_SIZE },
    order,
  );
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(requestedPage, pageCount);

  // E4 — audit the auditor. Each operator view of the log (with its active
  // filters) is itself recorded, attributed to the operator. Fire-and-forget:
  // recordAudit is fail-open, so it can never break the page render.
  const session = await getSession();
  await recordAudit({
    action: "admin.audit.view",
    actorKind: "operator",
    actorRef: session?.userId ?? null,
    params: { filters: filter, page: currentPage },
    result: "ok",
  });

  // Resolve slug-routed targets (mcp_server, collection) so the modal can name
  // them and deep-link. `targetId` is the UUID on some call sites and the slug
  // on others. We must NOT feed a slug into an `id IN (...)` clause: Postgres
  // coerces every bound param of that list to `uuid` regardless of the OR, so a
  // non-UUID string (e.g. "vuxenutbildning") raises 22P02 and fails the whole
  // page. Partition refs by shape and only compare each column to refs that fit.
  const tType = await getTranslations("Audit.targetType");
  const refsOf = (type: string) =>
    Array.from(
      new Set(rows.flatMap((r) => (r.targetType === type && r.targetId ? [r.targetId] : []))),
    );
  const isUuid = (ref: string) => UUID_RE.test(ref);
  const partition = (refs: string[]) => ({
    ids: refs.filter(isUuid),
    slugs: refs.filter((r) => !isUuid(r)),
  });
  const serverRefs = partition(refsOf("mcp_server"));
  const collectionRefs = partition(refsOf("collection"));

  const [serverRows, collectionRows] = await Promise.all([
    serverRefs.ids.length || serverRefs.slugs.length
      ? db
          .select({ id: mcpServer.id, slug: mcpServer.slug, name: mcpServer.name })
          .from(mcpServer)
          .where(
            or(
              serverRefs.ids.length ? inArray(mcpServer.id, serverRefs.ids) : undefined,
              serverRefs.slugs.length ? inArray(mcpServer.slug, serverRefs.slugs) : undefined,
            ),
          )
      : Promise.resolve([]),
    collectionRefs.ids.length || collectionRefs.slugs.length
      ? db
          .select({ id: collection.id, slug: collection.slug, name: collection.name })
          .from(collection)
          .where(
            or(
              collectionRefs.ids.length ? inArray(collection.id, collectionRefs.ids) : undefined,
              collectionRefs.slugs.length
                ? inArray(collection.slug, collectionRefs.slugs)
                : undefined,
            ),
          )
      : Promise.resolve([]),
  ]);

  // Keyed by `${type}:${ref}` where ref is whatever `targetId` held (id or slug).
  const resolvedTargets = new Map<string, { slug: string; name: string }>();
  for (const s of serverRows) {
    resolvedTargets.set(`mcp_server:${s.id}`, { slug: s.slug, name: s.name });
    resolvedTargets.set(`mcp_server:${s.slug}`, { slug: s.slug, name: s.name });
  }
  for (const c of collectionRows) {
    resolvedTargets.set(`collection:${c.id}`, { slug: c.slug, name: c.name });
    resolvedTargets.set(`collection:${c.slug}`, { slug: c.slug, name: c.name });
  }

  // Resolve actor refs (operator user / api-key grant) to display names — the
  // same primitive that names resource creators — so the ACTOR column reads as
  // a person/grant, not a bare UUID.
  const resolvedActors = await resolveActors(
    rows.map((r) => ({ kind: r.actorKind, ref: r.actorRef })),
  );

  // Service attribution: when the actor or target is an api-key that serves as
  // a service channel, the detail dialog shows the owning service alongside
  // the raw grant ref.
  const grantIdsOnPage = [
    ...new Set(
      rows.flatMap((r) => [
        ...(r.actorKind === "api_key" && r.actorRef ? [r.actorRef] : []),
        ...(r.targetType === "api_key" && r.targetId ? [r.targetId] : []),
      ]),
    ),
  ];
  const serviceByGrant = await mapServicesByGrantIds(grantIdsOnPage);
  const serviceRefFor = (id: string | null | undefined) => {
    const owner = id ? serviceByGrant.get(id) : undefined;
    return owner
      ? { id: owner.id, slug: owner.slug, name: owner.name, archived: owner.archived }
      : null;
  };

  const tableRows: AuditTableRow[] = rows.map((r) => {
    const hit =
      r.targetType && r.targetId ? resolvedTargets.get(`${r.targetType}:${r.targetId}`) : undefined;
    const actor = resolvedActors.get(actorKey(r.actorKind, r.actorRef)) ?? null;
    return {
      id: r.id,
      seq: r.seq,
      ts: r.ts,
      action: r.action,
      actorKind: r.actorKind,
      actorRef: r.actorRef,
      sessionRef: r.sessionRef,
      targetType: r.targetType,
      targetId: r.targetId,
      targetTypeLabel:
        r.targetType && LABELLED_TARGET_TYPES.has(r.targetType)
          ? tType(r.targetType)
          : r.targetType,
      targetName: hit?.name ?? null,
      targetHref: auditTargetHref(r.targetType, r.targetId, hit?.slug ?? null),
      actorName: actor?.name ?? null,
      actorIsSelf: r.actorKind === "operator" && !!session?.userId && r.actorRef === session.userId,
      actorHref: auditActorHref(r.actorKind, r.actorRef),
      toolName: r.toolName,
      result: r.result,
      errorMessage: r.errorMessage,
      latencyMs: r.latencyMs,
      sourceIp: r.sourceIp,
      traceUrl: langfuseTraceUrl(r.traceId),
      actorService: r.actorKind === "api_key" ? serviceRefFor(r.actorRef) : null,
      targetService: r.targetType === "api_key" ? serviceRefFor(r.targetId) : null,
    };
  });

  const paginationParams = new URLSearchParams();
  for (const key of ["q", "result", "period", "sort"] as const) {
    const value = firstParam(params[key]);
    if (value && value !== "all") paginationParams.set(key, value);
  }
  for (const action of actionFilters) paginationParams.append("action", action);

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
          {
            name: "action",
            label: t("filters.actionLabel"),
            multiple: true,
            values: actionFilters,
            options: actions.map((action) => ({ value: action, label: action })),
          },
          {
            name: "result",
            label: t("filters.resultLabel"),
            value: resultFilter,
            options: [
              { value: "all", label: t("filters.allResults") },
              { value: "ok", label: t("result.ok") },
              { value: "error", label: t("result.error") },
            ],
          },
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
        sort={{
          value: order,
          label: tSort("label"),
          options: [
            { value: "newest", label: tSort("options.newest") },
            { value: "oldest", label: tSort("options.oldest") },
          ],
        }}
      />

      {tableRows.length > 0 ? (
        <AuditTable rows={tableRows} />
      ) : (
        <EmptyState
          icon={<ScrollText className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
        />
      )}

      <ListPagination
        pathname="/audit"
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
