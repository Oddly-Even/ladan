"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { DataTable, type DataTableSelection } from "@/components/ui/data-table";
import type { UserRole } from "@/lib/auth/rbac";

export type UserTableRow = {
  id: string;
  displayName: string;
  username: string;
  email: string | null;
  role: UserRole;
  source: "local" | "idp";
  lastLoginAt: string | null;
  disabledAt: string | null;
  mustChangeCredentials: boolean;
};

export function UsersTable({
  rows,
  selection,
}: {
  rows: UserTableRow[];
  selection?: DataTableSelection<UserTableRow>;
}) {
  const t = useTranslations("Users");
  const tCol = useTranslations("Users.columns");
  const tRoles = useTranslations("Roles");
  const format = useFormatter();
  const now = useNow();

  const columns: ColumnDef<UserTableRow>[] = [
    {
      id: "name",
      header: tCol("name"),
      cell: ({ row }) => {
        const u = row.original;
        return (
          <div className="grid min-w-0 gap-0.5">
            <Link
              href={`/users/${u.id}`}
              title={u.displayName}
              className="text-foreground hover:text-brand block truncate text-sm font-medium underline-offset-4 hover:underline"
            >
              {u.displayName}
            </Link>
            <span className="text-muted-foreground truncate font-mono text-[11px]">
              {u.username}
              {u.email ? ` · ${u.email}` : ""}
            </span>
          </div>
        );
      },
      meta: { truncate: true },
    },
    {
      id: "role",
      header: tCol("role"),
      cell: ({ row }) => (
        <Badge variant="soft" className="font-mono text-[10px]">
          {tRoles(row.original.role)}
        </Badge>
      ),
      meta: { width: "w-28" },
    },
    {
      id: "source",
      header: tCol("source"),
      cell: ({ row }) => (
        <span className="text-muted-foreground text-[12px]">
          {row.original.source === "local" ? t("list.sourceLocal") : t("list.sourceIdp")}
        </span>
      ),
      meta: { width: "w-24" },
    },
    {
      id: "status",
      header: tCol("status"),
      cell: ({ row }) => {
        const u = row.original;
        if (!u.disabledAt && !u.mustChangeCredentials) {
          return <span className="text-muted-foreground text-[12px]">—</span>;
        }
        return (
          <span className="flex flex-wrap gap-1">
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
          </span>
        );
      },
      meta: { width: "w-40" },
    },
    {
      id: "lastLogin",
      header: tCol("lastLogin"),
      cell: ({ row }) => (
        <span className="text-muted-foreground text-[12px]">
          {row.original.lastLoginAt
            ? format.relativeTime(new Date(row.original.lastLoginAt), now)
            : t("list.lastLoginNever")}
        </span>
      ),
      meta: { width: "w-36" },
    },
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      selection={selection}
      aria-label={t("page.title")}
    />
  );
}
