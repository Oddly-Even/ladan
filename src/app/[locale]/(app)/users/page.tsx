import type { Metadata } from "next";
import { Users as UsersIcon } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { requireCan } from "@/lib/auth/authz";
import { listUsers } from "@/lib/auth/users";
import { byDate, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { NewUserDialog } from "./new-user-dialog";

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

type UserListRow = {
  id: string;
  displayName: string;
  role: string;
  lastLoginAt: Date | null;
};
const DEFAULT_SORT = "nameAsc";
const SORT_VALUES = new Set(["nameAsc", "lastLogin", "role"]);
const SORT_OPTIONS: SortOption<UserListRow>[] = [
  {
    value: "nameAsc",
    compare: thenBy(
      byString((u) => u.displayName),
      byString((u) => u.id),
    ),
  },
  {
    value: "lastLogin",
    compare: thenBy(
      byDate((u) => u.lastLoginAt, "desc"),
      byString((u) => u.id),
    ),
  },
  {
    value: "role",
    compare: thenBy(
      byString((u) => u.role),
      byString((u) => u.displayName),
      byString((u) => u.id),
    ),
  },
];

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Users.page");
  return { title: t("metaTitle") };
}

export default async function UsersPage({ searchParams }: { searchParams: SearchParams }) {
  await requireCan("manage", "User");
  const params = await searchParams;
  const t = await getTranslations("Users");
  const tRoles = await getTranslations("Roles");
  const tSort = await getTranslations("Sort");
  const tCommon = await getTranslations("Common");
  const fmt = await getFormatter();
  const allUsers = await listUsers();

  const query = firstParam(params.q);
  const sortValue = SORT_VALUES.has(firstParam(params.sort))
    ? firstParam(params.sort)
    : DEFAULT_SORT;
  const normalizedQuery = query.trim().toLowerCase();
  const users = sortRows(
    allUsers.filter((u) => {
      if (!normalizedQuery) return true;
      return `${u.displayName} ${u.username} ${u.email ?? ""}`
        .toLowerCase()
        .includes(normalizedQuery);
    }),
    SORT_OPTIONS,
    sortValue,
    DEFAULT_SORT,
  );

  const requestedPage = positiveInt(firstParam(params.page));
  const pageCount = Math.max(1, Math.ceil(users.length / PAGE_SIZE));
  const currentPage = Math.min(requestedPage, pageCount);
  const pageUsers = users.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const paginationParams = new URLSearchParams();
  for (const key of ["q", "sort"] as const) {
    const value = firstParam(params[key]);
    if (value) paginationParams.set(key, value);
  }

  return (
    <div>
      <PageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        action={<NewUserDialog />}
      />

      {allUsers.length === 0 ? (
        <EmptyState
          icon={<UsersIcon className="size-5" strokeWidth={1.5} />}
          title={t("empty.title")}
          description={t("empty.subtitle")}
        />
      ) : (
        <>
          <ListFilterControls
            query={query}
            searchLabel={t("list.searchLabel")}
            searchPlaceholder={t("list.searchPlaceholder")}
            resetLabel={t("list.reset")}
            emptyLabel={tCommon("noMatches")}
            facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
            resultSummary={t("list.results", { count: users.length, total: allUsers.length })}
            filters={[]}
            sort={{
              value: sortValue,
              label: tSort("label"),
              options: [
                { value: "nameAsc", label: tSort("options.nameAsc") },
                { value: "lastLogin", label: tSort("options.lastLogin") },
                { value: "role", label: tSort("options.role") },
              ],
            }}
          />

          {users.length === 0 ? (
            <EmptyState
              icon={<UsersIcon className="size-5" strokeWidth={1.5} />}
              title={t("list.noMatches")}
            />
          ) : (
            <div className="grid gap-3">
              {pageUsers.map((u) => (
                <Item
                  key={u.id}
                  variant="outline"
                  interactive
                  render={<Link href={`/users/${u.id}`} />}
                >
                  <ItemContent className="gap-2">
                    <div className="grid min-w-0 gap-0.5">
                      <ItemTitle className="text-foreground line-clamp-none block w-auto min-w-0 truncate tracking-[-0.005em]">
                        {u.displayName}
                      </ItemTitle>
                      <ItemDescription className="line-clamp-1 font-mono text-[11px]">
                        {u.username}
                        {u.email ? ` · ${u.email}` : ""}
                      </ItemDescription>
                    </div>
                    <div className="text-muted-foreground font-mono text-[11px]">
                      {u.lastLoginAt
                        ? t("list.lastLogin", { date: fmt.relativeTime(u.lastLoginAt) })
                        : t("list.lastLoginNever")}
                    </div>
                  </ItemContent>
                  <ItemActions className="self-start">
                    <Badge variant="soft" className="font-mono text-[10px]">
                      {tRoles(u.role)}
                    </Badge>
                    <Badge variant="soft" className="font-mono text-[10px]">
                      {u.source === "local" ? t("list.sourceLocal") : t("list.sourceIdp")}
                    </Badge>
                    {u.disabledAt ? (
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {t("list.disabled")}
                      </Badge>
                    ) : null}
                    {u.mustChangeCredentials ? (
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {t("list.mustChange")}
                      </Badge>
                    ) : null}
                  </ItemActions>
                </Item>
              ))}
            </div>
          )}

          <ListPagination
            pathname="/users"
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
