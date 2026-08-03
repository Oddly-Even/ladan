import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Server } from "lucide-react";
import {
  listMcpServers,
  mapCollectionRefsByServer,
  listToolNamesForMcpServer,
  type McpServerPublic,
} from "@/lib/mcp/mcp-servers";
import { requireCan } from "@/lib/auth/authz";
import { loadCreators } from "@/lib/audit/creators";
import { getSession } from "@/lib/auth/session";
import { listCollections } from "@/lib/providers/collections";
import { groupTagsByResourceId, listResourceTags, type ResourceTagRow } from "@/lib/resource-tags";
import { byDate, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";
import { listTemplatesAction } from "@/app/actions/mcp-templates";
import { NewEndpointDialog } from "./_components/new-endpoint-dialog";
import { loadTemplateFormOptions } from "./_components/load-template-form-options";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { ListFilterControls } from "../_components/list-filter-controls";
import { ListPagination } from "../_components/list-pagination";
import { ListTabs } from "../_components/list-tabs";
import { resourceTagFilterOptions } from "../_components/resource-tag-badges";
import { McpServersList } from "./mcp-servers-list";
import { type McpServerTableRow } from "./mcp-servers-table";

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
const SORT_VALUES = new Set(["nameAsc", "newest", "oldest"]);

type ServerRow = { server: McpServerPublic };
const SORT_OPTIONS: SortOption<ServerRow>[] = [
  {
    value: "nameAsc",
    compare: thenBy(
      byString((r) => r.server.name),
      byString((r) => r.server.id),
    ),
  },
  {
    value: "newest",
    compare: thenBy(
      byDate((r) => r.server.createdAt, "desc"),
      byString((r) => r.server.id),
    ),
  },
  {
    value: "oldest",
    compare: thenBy(
      byDate((r) => r.server.createdAt, "asc"),
      byString((r) => r.server.id),
    ),
  },
];

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("McpServers.list");
  return { title: t("metaTitle") };
}

export default async function McpServersPage({ searchParams }: { searchParams: SearchParams }) {
  await requireCan("manage", "McpServer");
  const params = await searchParams;
  const [servers, templates, collectionRows, formOptions, t, tTags, tCommon] = await Promise.all([
    listMcpServers(),
    listTemplatesAction(),
    listCollections(),
    loadTemplateFormOptions(),
    getTranslations("McpServers.list"),
    getTranslations("ResourceTags"),
    getTranslations("Common"),
  ]);
  const tSort = await getTranslations("Sort");

  const toolNamesByServer: Record<string, string[]> = {};
  await Promise.all(
    servers.map(async (s) => {
      toolNamesByServer[s.id] = await listToolNamesForMcpServer(s);
    }),
  );

  const collectionRefsByServer = await mapCollectionRefsByServer(collectionRows);

  const collectionSlugs = new Set(["all", ...collectionRows.map((collection) => collection.slug)]);
  const templateIds = new Set(["all", ...templates.map((template) => template.id)]);
  const query = firstParam(params.q);
  const collectionFilter = option(firstParam(params.collection), collectionSlugs);
  const authFilter = option(firstParam(params.auth), new Set(["all", "api_key", "oauth", "none"]));
  const templateFilter = option(firstParam(params.template), templateIds);
  const ownerFilter = option(firstParam(params.owner), new Set(["all", "operator", "external"]));
  const typeFilter = option(firstParam(params.type), new Set(["all", "server", "management"]));
  const requestedPage = positiveInt(firstParam(params.page));
  const sortValue = SORT_VALUES.has(firstParam(params.sort))
    ? firstParam(params.sort)
    : DEFAULT_SORT;
  const normalizedQuery = query.trim().toLowerCase();
  const rows = servers.map((server) => ({
    server,
    toolNames: toolNamesByServer[server.id] ?? [],
    collections: collectionRefsByServer.get(server.id) ?? [],
    tags: [] as ResourceTagRow[],
  }));
  const tagsByServer = groupTagsByResourceId(
    await listResourceTags(
      "mcp_server",
      rows.map((row) => row.server.id),
    ),
  );
  for (const row of rows) {
    row.tags = tagsByServer.get(row.server.id) ?? [];
  }
  const tagOptions = resourceTagFilterOptions(
    rows.flatMap((row) => row.tags),
    t("filters.allTags"),
    tTags,
  );
  const tagFilter = option(
    firstParam(params.tag),
    new Set(tagOptions.map((tagOption) => tagOption.value)),
  );
  // Every filter except the type tab. Rows passing this set the
  // per-tab counts, so each tab shows how many endpoints it would reveal under
  // the currently active filters.
  const matchesFilters = ({ server, toolNames, collections, tags }: (typeof rows)[number]) => {
    if (normalizedQuery) {
      const haystack = [
        server.name,
        server.description,
        server.slug,
        server.templateId ?? "",
        ...toolNames,
        ...collections.flatMap((collection) => [collection.name, collection.slug]),
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(normalizedQuery)) return false;
    }
    if (collectionFilter !== "all" && !collections.some((c) => c.slug === collectionFilter)) {
      return false;
    }
    if (authFilter !== "all" && server.authMode !== authFilter) return false;
    if (templateFilter !== "all" && server.templateId !== templateFilter) {
      return false;
    }
    if (ownerFilter === "operator" && server.externallyManaged) return false;
    if (ownerFilter === "external" && !server.externallyManaged) return false;
    if (tagFilter !== "all" && !tags.some((tag) => tag.key === tagFilter)) return false;
    return true;
  };
  const nonTypeRows = rows.filter(matchesFilters);
  // The management server gets its own tab and is kept out of the generic
  // "server" bucket so it reads as the distinct power-tool it is.
  const isManagementRow = (server: McpServerPublic) => server.templateId === "management";
  const tabCounts = {
    all: nonTypeRows.length,
    server: nonTypeRows.filter((row) => !isManagementRow(row.server)).length,
    management: nonTypeRows.filter((row) => isManagementRow(row.server)).length,
  };
  const filteredRows = sortRows(
    nonTypeRows.filter(({ server }) => {
      if (typeFilter === "server" && isManagementRow(server)) return false;
      if (typeFilter === "management" && !isManagementRow(server)) return false;
      return true;
    }),
    SORT_OPTIONS,
    sortValue,
    DEFAULT_SORT,
  );
  const pageCount = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const currentPage = Math.min(requestedPage, pageCount);
  const pageRows = filteredRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  // Creator attribution, derived from the audit log, only for the visible page
  // (allRows backs select-all and needs ids, not display).
  const session = await getSession();
  const creators = await loadCreators(
    "mcp_server",
    pageRows.map(({ server }) => server.id),
  );
  const toTableRow = (
    { server, toolNames, collections, tags }: (typeof filteredRows)[number],
    withCreator: boolean,
  ): McpServerTableRow => {
    const createdBy = withCreator ? (creators.get(server.id) ?? null) : null;
    return {
      slug: server.slug,
      name: server.name,
      templateId: server.templateId,
      authMode: server.authMode,
      requiredScopes: server.requiredScopes,
      tags,
      collectionCount: collections.length,
      toolCount: toolNames.length,
      isManagement: isManagementRow(server),
      createdAt: new Date(server.createdAt).toISOString(),
      createdBy,
      createdByIsSelf:
        !!createdBy && createdBy.kind === "operator" && createdBy.ref === session?.userId,
    };
  };
  const paginationParams = new URLSearchParams();
  for (const key of [
    "q",
    "collection",
    "auth",
    "template",
    "owner",
    "tag",
    "type",
    "sort",
  ] as const) {
    const value = firstParam(params[key]);
    if (value && value !== "all") paginationParams.set(key, value);
  }

  return (
    <div>
      <PageHeader
        title={t("header.title")}
        subtitle={t("header.subtitle")}
        action={
          <NewEndpointDialog
            templates={templates}
            modelOptions={formOptions.modelOptions}
            collectionOptions={formOptions.collectionOptions}
            grantOptions={formOptions.grantOptions}
          />
        }
      />

      {servers.length === 0 ? (
        <EmptyState
          icon={<Server className="size-5" strokeWidth={1.5} />}
          title={t("empty.title")}
          description={t("empty.description")}
        />
      ) : (
        <>
          <ListTabs
            pathname="/mcp-servers"
            searchParams={paginationParams}
            paramName="type"
            activeValue={typeFilter}
            tabs={[
              { value: "all", label: t("tabs.all"), count: tabCounts.all },
              { value: "server", label: t("tabs.servers"), count: tabCounts.server },
              ...(tabCounts.management > 0
                ? [
                    {
                      value: "management",
                      label: t("tabs.management"),
                      count: tabCounts.management,
                    },
                  ]
                : []),
            ]}
          />
          <ListFilterControls
            query={query}
            searchLabel={t("filters.searchLabel")}
            searchPlaceholder={t("filters.searchPlaceholder")}
            resetLabel={t("filters.reset")}
            emptyLabel={tCommon("noMatches")}
            facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
            resultSummary={t("filters.results", {
              count: filteredRows.length,
              total: servers.length,
            })}
            filters={[
              {
                name: "collection",
                label: t("filters.collectionLabel"),
                value: collectionFilter,
                options: [
                  { value: "all", label: t("filters.allCollections") },
                  ...collectionRows.map((collection) => ({
                    value: collection.slug,
                    label: collection.name,
                  })),
                ],
              },
              {
                name: "auth",
                label: t("filters.authLabel"),
                value: authFilter,
                options: [
                  { value: "all", label: t("filters.allAuth") },
                  { value: "api_key", label: t("filters.apiKey") },
                  { value: "oauth", label: t("filters.oauth") },
                  { value: "enterprise_oauth", label: t("filters.enterpriseOauth") },
                  { value: "none", label: t("filters.none") },
                ],
              },
              {
                name: "template",
                label: t("filters.templateLabel"),
                value: templateFilter,
                options: [
                  { value: "all", label: t("filters.allTemplates") },
                  ...templates.map((template) => ({
                    value: template.id,
                    label: template.name,
                  })),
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
                { value: "oldest", label: tSort("options.oldest") },
              ],
            }}
          />

          {pageRows.length > 0 ? (
            <McpServersList
              rows={pageRows.map((r) => toTableRow(r, true))}
              allRows={filteredRows.map((r) => toTableRow(r, false))}
            />
          ) : (
            <EmptyState
              icon={<Server className="size-5" strokeWidth={1.5} />}
              title={t("filters.emptyTitle")}
              description={t("filters.emptyDescription")}
            />
          )}

          <ListPagination
            pathname="/mcp-servers"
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
