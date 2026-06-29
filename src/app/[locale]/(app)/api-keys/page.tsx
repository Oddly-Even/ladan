import type { Metadata } from "next";
import { KeyRound } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { loadCreators } from "@/lib/audit/creators";
import { getSession } from "@/lib/auth/session";
import { requireCan } from "@/lib/auth/authz";
import {
  listApiKeyOrigins,
  listApiKeysGroupedPage,
  listApiKeysPage,
  listApiKeyTagOptions,
  type ApiKeyListFilter,
} from "@/lib/auth/api-keys";
import { listCollectionIdsWithTabularFiles, listCollections } from "@/lib/providers/collections";
import { listConnections as listOwuiConnections } from "@/lib/openwebui/connection";
import { listConnections as listEneoConnections } from "@/lib/eneo/connection";
import { findBindingsForGrants } from "@/lib/grants/target-bindings";
import { grantCostMap } from "@/lib/usage/summary";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { NewApiKeySplitButton } from "./_components/new-api-key-split-button";
import { toApiKeyListRow } from "./_components/api-key-row";
import { ApiKeysList } from "./_components/api-keys-list";
import type { ApiKeyTableRow } from "./_components/api-keys-table";
import { ListFilterControls } from "../_components/list-filter-controls";
import { ListPagination } from "../_components/list-pagination";

export const dynamic = "force-dynamic";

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

const GROUP_BY_VALUES = new Set(["group", "origin", "none"]);
const PAGE_SIZE = 25;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("ApiKeys.page");
  return { title: t("metaTitle") };
}

/** Human label for an origin bucket; falls back to the raw value for unknowns. */
function originLabel(origin: string, t: (k: string) => string): string {
  switch (origin) {
    case "manual":
      return t("manual");
    case "eneo":
      return t("eneo");
    case "openwebui":
      return t("openwebui");
    default:
      return origin;
  }
}

export default async function ApiKeysPage({ searchParams }: { searchParams: SearchParams }) {
  await requireCan("manage", "ApiKey");
  const params = await searchParams;
  const [
    collections,
    origins,
    tagOptions,
    t,
    tGroups,
    tCommon,
    tabularCollectionIds,
    owuiConnections,
    eneoConnections,
  ] = await Promise.all([
    listCollections(),
    listApiKeyOrigins(),
    listApiKeyTagOptions(),
    getTranslations("ApiKeys"),
    getTranslations("ApiKeys.groups"),
    getTranslations("Common"),
    listCollectionIdsWithTabularFiles(),
    listOwuiConnections(),
    listEneoConnections(),
  ]);

  // Resolve collection ids and connection ids to display labels for the list —
  // both already loaded, so the row mapper adds no queries.
  const collectionNameById = new Map(collections.map((c) => [c.id, c.name]));
  const connectionLabelById = new Map(
    [...owuiConnections, ...eneoConnections].map((c) => [c.id, c.label]),
  );

  const openWizard = firstParam(params.new) === "1";
  const collectionOptions = collections.map((c) => ({
    id: c.id,
    slug: c.slug,
    name: c.name,
    hasTabularFiles: tabularCollectionIds.has(c.id),
  }));
  const query = firstParam(params.q);
  const knownOrigins = new Set(origins);
  const originFilters = allParams(params.origin).filter((o) => knownOrigins.has(o));
  const knownTagKeys = new Set(tagOptions.map((o) => o.key));
  const tagFilters = allParams(params.tag).filter((k) => knownTagKeys.has(k));
  const statusFilter = option(firstParam(params.status), new Set(["active", "revoked"]));
  const groupBy = GROUP_BY_VALUES.has(firstParam(params.groupBy))
    ? firstParam(params.groupBy)
    : "group";
  const requestedPage = positiveInt(firstParam(params.page));

  const filter: ApiKeyListFilter = {
    query: query || undefined,
    origins: originFilters.length > 0 ? originFilters : undefined,
    tagKeys: tagFilters.length > 0 ? tagFilters : undefined,
    status: statusFilter === "all" ? undefined : (statusFilter as "active" | "revoked"),
  };
  const hasFacets = origins.length > 0 || tagOptions.length > 0;

  // Pagination URL carries every active facet except `page` (set per link).
  const paginationParams = new URLSearchParams();
  if (query) paginationParams.set("q", query);
  if (statusFilter !== "all") paginationParams.set("status", statusFilter);
  if (groupBy !== "group") paginationParams.set("groupBy", groupBy);
  for (const o of originFilters) paginationParams.append("origin", o);
  for (const k of tagFilters) paginationParams.append("tag", k);

  // One paginator drives both views: every page is PAGE_SIZE grants, and the
  // grouped view just clusters that page's grants into visual sections — so the
  // total, the summary, and the page count are grant counts in both cases.
  const isFlat = groupBy === "none";
  const by = groupBy === "origin" ? "origin" : "group";
  const pageSize = PAGE_SIZE;
  const offset = (requestedPage - 1) * pageSize;

  const flat = isFlat ? await listApiKeysPage(filter, { offset, limit: pageSize }) : null;
  const grouped = isFlat
    ? null
    : await listApiKeysGroupedPage(by, filter, { offset, limit: pageSize });

  const total = isFlat ? (flat?.total ?? 0) : (grouped?.total ?? 0);
  const summary = t("list.totalCount", { count: total });
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(requestedPage, pageCount);

  // Stamp each grouped row with its section metadata (the query already keeps
  // a group's members together); the table renders a section-header row where
  // the key changes, so a group spanning a page boundary just repeats its
  // header with the same full count. The NUL-prefixed sentinel can't collide
  // with a real (user-named) group key.
  const pageRows = isFlat ? (flat?.rows ?? []) : (grouped?.rows ?? []);
  // Serving cost + integration bindings + creators for just this page's grants
  // (one query each). Creators are derived from the audit log by grant UUID.
  const session = await getSession();
  const [costByGrant, bindings, creators] = await Promise.all([
    grantCostMap(pageRows.map((r) => r.id)),
    findBindingsForGrants(pageRows.map((r) => r.id)),
    loadCreators(
      "api_key",
      pageRows.map((r) => r.id),
    ),
  ]);
  const bindingByGrant = new Map(bindings.map((b) => [b.apiKeyId, b]));
  const rowOpts = (id: string) => ({
    collectionName: (cid: string) => collectionNameById.get(cid),
    connectionLabel: (connId: string) => connectionLabelById.get(connId),
    binding: bindingByGrant.get(id) ?? null,
  });
  // Resolve "who created this grant" + whether that is the acting operator,
  // for both the flat and grouped row-build sites.
  const creatorFields = (id: string) => {
    const createdBy = creators.get(id) ?? null;
    return {
      createdBy,
      createdByIsSelf:
        !!createdBy && createdBy.kind === "operator" && createdBy.ref === session?.userId,
    };
  };
  const tableRows: ApiKeyTableRow[] = isFlat
    ? (flat?.rows ?? []).map((r) => ({
        ...toApiKeyListRow(r, rowOpts(r.id)),
        section: null,
        cost30d: costByGrant.get(r.id) ?? [],
        ...creatorFields(r.id),
      }))
    : (grouped?.rows ?? []).map((r) => ({
        ...toApiKeyListRow(r, rowOpts(r.id)),
        cost30d: costByGrant.get(r.id) ?? [],
        ...creatorFields(r.id),
        section: {
          key: r.groupKey ?? "\u0000ungrouped",
          label:
            r.groupKey === null
              ? tGroups("ungrouped")
              : by === "origin"
                ? originLabel(r.groupKey, tGroups)
                : r.groupKey,
          count: r.groupSize,
        },
      }));

  const pagination = (
    <ListPagination
      pathname="/api-keys"
      searchParams={paginationParams}
      currentPage={currentPage}
      pageCount={pageCount}
      labels={{
        previous: t("pagination.previous"),
        next: t("pagination.next"),
        page: (page) => t("pagination.page", { page }),
      }}
    />
  );

  return (
    <div>
      <PageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        action={<NewApiKeySplitButton collections={collectionOptions} initialOpen={openWizard} />}
      />

      <ListFilterControls
        query={query}
        searchLabel={t("list.searchLabel")}
        searchPlaceholder={t("list.searchPlaceholder")}
        resetLabel={t("list.reset")}
        emptyLabel={tCommon("noMatches")}
        facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
        resultSummary={summary}
        filters={[
          ...(origins.length > 0
            ? [
                {
                  name: "origin",
                  label: t("list.originLabel"),
                  multiple: true as const,
                  values: originFilters,
                  options: origins.map((o) => ({ value: o, label: originLabel(o, tGroups) })),
                },
              ]
            : []),
          ...(tagOptions.length > 0
            ? [
                {
                  name: "tag",
                  label: t("list.tagLabel"),
                  multiple: true as const,
                  values: tagFilters,
                  options: tagOptions.map((o) => ({ value: o.key, label: o.label })),
                },
              ]
            : []),
          {
            name: "status",
            label: t("list.statusLabel"),
            value: statusFilter,
            options: [
              { value: "all", label: t("list.filterAll") },
              { value: "active", label: t("list.filterActive") },
              { value: "revoked", label: t("list.filterRevoked") },
            ],
          },
        ]}
        groupBy={{
          value: groupBy,
          label: tGroups("groupByLabel"),
          options: [
            { value: "group", label: tGroups("byGroup") },
            { value: "origin", label: tGroups("byOrigin") },
            { value: "none", label: tGroups("byNone") },
          ],
        }}
      />

      {total === 0 ? (
        <EmptyState
          icon={<KeyRound className="size-5" strokeWidth={1.5} />}
          title={hasFacets ? t("list.noMatches") : t("empty.title")}
          description={hasFacets ? undefined : t("empty.subtitle")}
          primaryAction={
            hasFacets ? undefined : <NewApiKeySplitButton collections={collectionOptions} />
          }
        />
      ) : (
        <>
          <ApiKeysList rows={tableRows} />
          {pagination}
        </>
      )}
    </div>
  );
}
