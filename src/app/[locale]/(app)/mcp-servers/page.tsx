import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ArrowRight, Server } from "lucide-react";
import {
  listMcpServers,
  listMcpServersForCollection,
  listToolNamesForMcpServer,
  type McpServerPublic,
} from "@/lib/mcp/mcp-servers";
import { requireCan } from "@/lib/auth/authz";
import { listCollections } from "@/lib/providers/collections";
import { groupTagsByResourceId, listResourceTags, type ResourceTagRow } from "@/lib/resource-tags";
import { byDate, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";
import { listTemplatesAction } from "@/app/actions/mcp-templates";
import { loadConfig } from "@/lib/config";
import { Item, ItemActions, ItemContent, ItemFooter, ItemTitle } from "@/components/ui/item";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Link } from "@/i18n/navigation";
import { ListFilterControls } from "../_components/list-filter-controls";
import { ListPagination } from "../_components/list-pagination";
import { ListTabs } from "../_components/list-tabs";
import { ResourceTagBadges, resourceTagFilterOptions } from "../_components/resource-tag-badges";
import { McpServerActions } from "./mcp-server-actions";
import { AuthModeBadge } from "./auth-mode-badge";
import { ManagementBadge } from "./management-badge";

export const dynamic = "force-dynamic";

const SUMMARY_MAX_CHARS = 40;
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
  const [servers, templates, collectionRows, t, tCard, tTags, tCommon] = await Promise.all([
    listMcpServers(),
    listTemplatesAction(),
    listCollections(),
    getTranslations("McpServers.list"),
    getTranslations("McpServers.card"),
    getTranslations("ResourceTags"),
    getTranslations("Common"),
  ]);
  const tSort = await getTranslations("Sort");
  const baseUrl = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");

  const toolNamesByServer: Record<string, string[]> = {};
  await Promise.all(
    servers.map(async (s) => {
      toolNamesByServer[s.id] = await listToolNamesForMcpServer(s);
    }),
  );

  const collectionRefsByServer = new Map<string, Array<{ slug: string; name: string }>>();
  await Promise.all(
    collectionRows.map(async (collection) => {
      const exposingServers = await listMcpServersForCollection(collection.id, collection.slug);
      for (const server of exposingServers) {
        const refs = collectionRefsByServer.get(server.id) ?? [];
        refs.push({ slug: collection.slug, name: collection.name });
        collectionRefsByServer.set(server.id, refs);
      }
    }),
  );

  const collectionSlugs = new Set(["all", ...collectionRows.map((collection) => collection.slug)]);
  const templateIds = new Set(["all", "freeform", ...templates.map((template) => template.id)]);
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
  // Every filter except the Gateway/Server type tab. Rows passing this set the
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
    if (templateFilter === "freeform" && server.templateId) return false;
    if (
      templateFilter !== "all" &&
      templateFilter !== "freeform" &&
      server.templateId !== templateFilter
    ) {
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
      <PageHeader title={t("header.title")} subtitle={t("header.subtitle")} />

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
            key={`${query}|${collectionFilter}|${authFilter}|${templateFilter}|${ownerFilter}|${tagFilter}|${sortValue}`}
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
                  { value: "none", label: t("filters.none") },
                ],
              },
              {
                name: "template",
                label: t("filters.templateLabel"),
                value: templateFilter,
                options: [
                  { value: "all", label: t("filters.allTemplates") },
                  { value: "freeform", label: t("filters.freeform") },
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
            <div className="grid gap-3">
              {pageRows.map(({ server, toolNames, collections, tags }) => (
                <ServerCard
                  key={server.id}
                  server={server}
                  toolNames={toolNames}
                  collections={collections}
                  tags={tags}
                  baseUrl={baseUrl}
                  t={tCard}
                />
              ))}
            </div>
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

function ServerCard({
  server: s,
  toolNames,
  collections,
  tags,
  baseUrl,
  t,
}: {
  server: McpServerPublic;
  toolNames: string[];
  collections: Array<{ slug: string; name: string }>;
  tags: ResourceTagRow[];
  baseUrl: string;
  t: Awaited<ReturnType<typeof getTranslations<"McpServers.card">>>;
}) {
  const joined = toolNames.join(", ");
  const summary =
    joined.length <= SUMMARY_MAX_CHARS ? joined : `${joined.slice(0, SUMMARY_MAX_CHARS - 1)}…`;
  return (
    <Item variant="outline">
      <ItemContent className="gap-2">
        <Link href={`/mcp-servers/${s.slug}`} className="min-w-0 outline-none">
          <div className="text-foreground flex items-center gap-2">
            <ItemTitle className="tracking-[-0.005em]">{s.name}</ItemTitle>
            {s.templateId === "management" ? (
              <ManagementBadge label={t("managementBadge")} />
            ) : s.templateId ? (
              <Badge variant="soft" className="font-mono text-[10px]">
                {s.templateId}
              </Badge>
            ) : null}
            <ResourceTagBadges
              tags={
                s.templateId === "management"
                  ? tags.filter((tag) => tag.key !== "template:management")
                  : tags
              }
            />
          </div>
        </Link>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px]">
          <span>{s.slug}</span>
          <span aria-hidden>·</span>
          <AuthModeBadge mode={s.authMode} />
          <span aria-hidden>·</span>
          <span className="truncate">
            {baseUrl}/mcp/{s.slug}
          </span>
        </div>
        {s.description ? (
          <p className="text-muted-foreground line-clamp-2 text-[13px] leading-snug">
            {s.description}
          </p>
        ) : null}
        {collections.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {collections.map((collection) => (
              <Link
                key={collection.slug}
                href={`/collections/${collection.slug}`}
                className="focus-visible:ring-ring/50 min-w-0 rounded-full outline-none focus-visible:ring-[3px]"
              >
                <Badge
                  variant="soft"
                  className="hover:bg-brand-muted/80 max-w-52 truncate hover:underline"
                >
                  {collection.name}
                </Badge>
              </Link>
            ))}
          </div>
        ) : null}
      </ItemContent>
      <ItemActions className="self-start">
        <McpServerActions
          slug={s.slug}
          toolCount={toolNames.length}
          authMode={s.authMode}
          requiredScopes={s.requiredScopes}
        />
      </ItemActions>
      <ItemFooter className="text-muted-foreground text-[12px]">
        <span>
          {toolNames.length === 0 ? (
            <span className="italic">{t("noTools")}</span>
          ) : (
            <>
              {t("toolCount", { count: toolNames.length })}
              {summary ? (
                <>
                  {" · "}
                  <span className="font-mono">{summary}</span>
                </>
              ) : null}
            </>
          )}
        </span>
        <Link
          href={`/mcp-servers/${s.slug}`}
          className="text-foreground hover:text-brand inline-flex items-center gap-1 transition-colors"
        >
          {t("manage")}
          <ArrowRight className="size-3" aria-hidden />
        </Link>
      </ItemFooter>
    </Item>
  );
}
