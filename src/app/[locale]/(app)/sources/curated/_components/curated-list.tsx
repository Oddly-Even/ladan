"use client";

/**
 * Client wrapper adding page-scoped bulk tag + bulk delete to the curated
 * catalog. Both reuse the heterogeneous source-row actions (curated rows carry
 * `kind: "curated"`, no crawl source), so behaviour matches /sources exactly.
 */
import * as React from "react";
import { Tag, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { BulkActionBar, type BulkAction } from "@/app/[locale]/(app)/_components/bulk-action-bar";
import { BulkTagSidebar } from "@/app/[locale]/(app)/_components/bulk-tag-sidebar";
import { bulkDeleteSourceRowsAction, bulkTagSourceRowsAction } from "@/app/actions/sources";
import { CuratedTable, type CuratedRow } from "./curated-table";

export function CuratedList({ rows }: { rows: CuratedRow[] }) {
  const t = useTranslations("BulkActions");
  const router = useRouter();
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);

  const count = selectedIds.length;

  // Quick-add suggestions: content tags already in use across the listed rows.
  const existingTags = React.useMemo(() => {
    const seen = new Map<string, { key: string; label: string }>();
    for (const row of rows) {
      for (const tag of row.tags) if (!seen.has(tag.key)) seen.set(tag.key, tag);
    }
    return [...seen.values()];
  }, [rows]);

  const toItems = (ids: string[]) =>
    ids.map((id) => ({ id, kind: "curated" as const, crawlSourceId: null }));

  const actions: BulkAction[] = [
    {
      id: "tag",
      label: t("tag"),
      icon: <Tag />,
      picker: ({ open, onCancel, onPick }) => (
        <BulkTagSidebar
          open={open}
          count={count}
          existingTags={existingTags}
          onCancel={onCancel}
          onPick={onPick}
        />
      ),
      run: (ids, target) => {
        const tag = target ? JSON.parse(target) : null;
        if (!tag) return Promise.resolve({ succeeded: [], failed: [] });
        return bulkTagSourceRowsAction(toItems(ids), tag);
      },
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
      run: (ids) => bulkDeleteSourceRowsAction(toItems(ids)),
    },
  ];

  return (
    <>
      <CuratedTable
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
