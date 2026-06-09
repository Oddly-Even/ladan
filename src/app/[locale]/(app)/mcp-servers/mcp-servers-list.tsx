"use client";

/**
 * Client wrapper adding page-scoped bulk delete to the MCP-servers table. The
 * system/management server's delete guard lives in `deleteMcpServerCommand` and
 * surfaces per-item in the partial-failure toast.
 */
import * as React from "react";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { BulkActionBar, type BulkAction } from "@/app/[locale]/(app)/_components/bulk-action-bar";
import { bulkDeleteMcpServersAction } from "@/app/actions/mcp-servers";
import { McpServersTable, type McpServerTableRow } from "./mcp-servers-table";

export function McpServersList({
  rows,
  allRows,
}: {
  rows: McpServerTableRow[];
  allRows?: McpServerTableRow[];
}) {
  const t = useTranslations("BulkActions");
  const router = useRouter();
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);

  const selectableRows = allRows ?? rows;
  const allIds = React.useMemo(() => selectableRows.map((r) => r.slug), [selectableRows]);
  const count = selectedIds.length;

  const actions: BulkAction[] = [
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
      run: (slugs) => bulkDeleteMcpServersAction(slugs),
    },
  ];

  return (
    <>
      <McpServersTable
        rows={rows}
        selection={{
          selectedIds,
          onChange: setSelectedIds,
          ariaLabel: {
            header: t("selectAll"),
            row: (r) => t("selectRow", { label: r.name }),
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
