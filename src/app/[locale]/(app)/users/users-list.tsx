"use client";

/**
 * Client wrapper adding page-scoped bulk actions to the users table: delete,
 * disable, enable. Per-item guards (last admin, self-action) live in the
 * single-item commands and surface in the partial-failure toast.
 */
import * as React from "react";
import { Ban, CircleCheck, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { BulkActionBar, type BulkAction } from "@/app/[locale]/(app)/_components/bulk-action-bar";
import { bulkDeleteUsersAction, bulkSetUsersDisabledAction } from "@/app/actions/users";
import { UsersTable, type UserTableRow } from "./users-table";

export function UsersList({ rows, allRows }: { rows: UserTableRow[]; allRows?: UserTableRow[] }) {
  const t = useTranslations("BulkActions");
  const router = useRouter();
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);

  const selectableRows = allRows ?? rows;
  const allIds = React.useMemo(() => selectableRows.map((r) => r.id), [selectableRows]);
  const count = selectedIds.length;

  const actions: BulkAction[] = [
    {
      id: "disable",
      label: t("disable"),
      icon: <Ban />,
      run: (ids) => bulkSetUsersDisabledAction(ids, true),
    },
    {
      id: "enable",
      label: t("enable"),
      icon: <CircleCheck />,
      run: (ids) => bulkSetUsersDisabledAction(ids, false),
    },
    {
      id: "delete",
      label: t("delete"),
      icon: <Trash2 />,
      destructive: true,
      confirm: {
        title: t("confirmDeleteTitle", { count }),
        body: t("confirmDeleteBody"),
        confirmLabel: t("delete"),
      },
      run: (ids) => bulkDeleteUsersAction(ids),
    },
  ];

  return (
    <>
      <UsersTable
        rows={rows}
        selection={{
          selectedIds,
          onChange: setSelectedIds,
          ariaLabel: {
            header: t("selectAll"),
            row: (r) => t("selectRow", { label: r.displayName }),
          },
        }}
      />
      <BulkActionBar
        selectedIds={selectedIds}
        actions={actions}
        onClear={() => setSelectedIds([])}
        onDone={() => router.refresh()}
        totalCount={allIds.length}
        onSelectAll={() => setSelectedIds(allIds)}
      />
    </>
  );
}
