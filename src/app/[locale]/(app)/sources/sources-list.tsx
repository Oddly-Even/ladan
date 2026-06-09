"use client";

/**
 * Client wrapper adding page-scoped bulk delete to the heterogeneous sources
 * overview. Web rows delete their crawl source, push rows delete the data
 * source; manual-upload rows have no standalone delete and fail with a clear
 * message (surfaced in the partial toast).
 */
import * as React from "react";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { BulkActionBar, type BulkAction } from "@/app/[locale]/(app)/_components/bulk-action-bar";
import { bulkDeleteSourceRowsAction } from "@/app/actions/sources";
import { SourcesTable, type SourceRow } from "./sources-table";

export function SourcesList({ rows }: { rows: SourceRow[] }) {
  const t = useTranslations("BulkActions");
  const router = useRouter();
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);

  const byId = React.useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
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
      run: (ids) =>
        bulkDeleteSourceRowsAction(
          ids.flatMap((id) => {
            const row = byId.get(id);
            return row ? [{ id: row.id, kind: row.kind, crawlSourceId: row.crawlSourceId }] : [];
          }),
        ),
    },
  ];

  return (
    <>
      <SourcesTable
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
      />
    </>
  );
}
