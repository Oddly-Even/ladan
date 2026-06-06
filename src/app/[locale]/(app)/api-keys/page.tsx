import type { Metadata } from "next";
import { KeyRound } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { listApiKeys } from "@/lib/auth/api-keys";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { listCollections } from "@/lib/providers/collections";
import { byDate, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { NewApiKeyDialog } from "./new-api-key-dialog";
import { ApiKeyCards, type ApiKeyListRow } from "./_components/api-keys-browser";
import { ListFilterControls } from "../_components/list-filter-controls";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function option(value: string, allowed: Set<string>): string {
  return allowed.has(value) ? value : "all";
}

const DEFAULT_SORT = "newest";
const SORT_VALUES = new Set(["newest", "oldest", "lastUsed", "nameAsc"]);

/** Every option ends with an id tiebreaker so equal keys keep a stable order. */
const SORT_OPTIONS: SortOption<ApiKeyListRow>[] = [
  {
    value: "newest",
    compare: thenBy(
      byDate((r) => r.createdAt, "desc"),
      byString((r) => r.id),
    ),
  },
  {
    value: "oldest",
    compare: thenBy(
      byDate((r) => r.createdAt, "asc"),
      byString((r) => r.id),
    ),
  },
  {
    value: "lastUsed",
    compare: thenBy(
      byDate((r) => r.lastUsedAt, "desc"),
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
];

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("ApiKeys.page");
  return { title: t("metaTitle") };
}

export default async function ApiKeysPage({ searchParams }: { searchParams: SearchParams }) {
  await requireCan("manage", "ApiKey");
  const params = await searchParams;
  const [keys, servers, collections, t, tSort, tCommon] = await Promise.all([
    listApiKeys(),
    listMcpServers(),
    listCollections(),
    getTranslations("ApiKeys"),
    getTranslations("Sort"),
    getTranslations("Common"),
  ]);
  // The Dashboard "Connect an integration" CTA links here with ?new=1 to start the wizard.
  const openWizard = firstParam(params.new) === "1";
  const apiKeyServers = servers
    .filter((s) => s.authMode === "api_key")
    .map((s) => ({ id: s.id, slug: s.slug, name: s.name }));
  const collectionOptions = collections.map((c) => ({ id: c.id, slug: c.slug, name: c.name }));

  // Counts + ISO dates only — keeps the client payload small at hundreds of keys.
  const rows: ApiKeyListRow[] = keys.map((k) => ({
    id: k.id,
    name: k.name,
    tokenPreview: k.tokenPreview,
    scopeKind: k.scopeKind,
    mcpServerCount: k.mcpServerIds.length,
    apiAccess: k.apiAccess,
    capabilityCount: k.capabilities?.length ?? null,
    collectionCount: k.collectionIds.length,
    createdAt: k.createdAt.toISOString(),
    lastUsedAt: k.lastUsedAt ? k.lastUsedAt.toISOString() : null,
    revoked: k.revokedAt !== null,
  }));

  const query = firstParam(params.q);
  const statusFilter = option(firstParam(params.status), new Set(["active", "revoked", "scoped"]));
  const sortValue = SORT_VALUES.has(firstParam(params.sort))
    ? firstParam(params.sort)
    : DEFAULT_SORT;

  const normalizedQuery = query.trim().toLowerCase();
  const filtered = sortRows(
    rows.filter((k) => {
      if (normalizedQuery && !`${k.name} ${k.tokenPreview}`.toLowerCase().includes(normalizedQuery))
        return false;
      if (statusFilter === "active" && k.revoked) return false;
      if (statusFilter === "revoked" && !k.revoked) return false;
      if (statusFilter === "scoped" && k.capabilityCount === null && k.collectionCount === 0)
        return false;
      return true;
    }),
    SORT_OPTIONS,
    sortValue,
    DEFAULT_SORT,
  );

  return (
    <div>
      <PageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        action={
          <NewApiKeyDialog
            servers={apiKeyServers}
            collections={collectionOptions}
            initialOpen={openWizard}
          />
        }
      />

      {keys.length === 0 ? (
        <EmptyState
          icon={<KeyRound className="size-5" strokeWidth={1.5} />}
          title={t("empty.title")}
          description={t("empty.subtitle")}
          primaryAction={
            <NewApiKeyDialog servers={apiKeyServers} collections={collectionOptions} />
          }
        />
      ) : (
        <>
          <ListFilterControls
            key={`${query}|${statusFilter}|${sortValue}`}
            query={query}
            searchLabel={t("list.searchLabel")}
            searchPlaceholder={t("list.searchPlaceholder")}
            resetLabel={t("list.reset")}
            emptyLabel={tCommon("noMatches")}
            facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
            resultSummary={t("list.resultCount", { shown: filtered.length, total: keys.length })}
            filters={[
              {
                name: "status",
                label: t("list.statusLabel"),
                value: statusFilter,
                options: [
                  { value: "all", label: t("list.filterAll") },
                  { value: "active", label: t("list.filterActive") },
                  { value: "revoked", label: t("list.filterRevoked") },
                  { value: "scoped", label: t("list.filterScoped") },
                ],
              },
            ]}
            sort={{
              value: sortValue,
              label: tSort("label"),
              options: [
                { value: "newest", label: tSort("options.newest") },
                { value: "oldest", label: tSort("options.oldest") },
                { value: "lastUsed", label: tSort("options.lastUsed") },
                { value: "nameAsc", label: tSort("options.nameAsc") },
              ],
            }}
          />

          {filtered.length > 0 ? (
            <ApiKeyCards keys={filtered} />
          ) : (
            <EmptyState
              icon={<KeyRound className="size-5" strokeWidth={1.5} />}
              title={t("list.noMatches")}
            />
          )}
        </>
      )}
    </div>
  );
}
