"use client";

/**
 * Client wrapper adding page-scoped bulk selection to the collections table.
 * Bulk actions: tag (shared picker) and delete (cascade-aware confirm — delete
 * drops the collection and its Tier-2 search tables). Collections are keyed by
 * slug, so selection ids are slugs.
 */
import * as React from "react";
import { Tag, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { BulkActionBar, type BulkAction } from "@/app/[locale]/(app)/_components/bulk-action-bar";
import { BulkTagPicker } from "@/app/[locale]/(app)/_components/bulk-tag-picker";
import { resourceTagLabel } from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { bulkDeleteCollectionsAction, bulkTagCollectionsAction } from "@/app/actions/collections";
import { CollectionsTable, type CollectionTableRow } from "./collections-table";

export function CollectionsList({
  rows,
  allRows,
}: {
  /** The current page's rows — what the table renders. */
  rows: CollectionTableRow[];
  /** Every row matching the current filter across all pages — backs "select all N". */
  allRows?: CollectionTableRow[];
}) {
  const t = useTranslations("BulkActions");
  const tTags = useTranslations("ResourceTags");
  const router = useRouter();
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);

  const selectableRows = allRows ?? rows;
  const allIds = React.useMemo(() => selectableRows.map((r) => r.slug), [selectableRows]);
  const count = selectedIds.length;

  const existingTags = React.useMemo(() => {
    const seen = new Map<string, { key: string; label: string }>();
    for (const row of selectableRows) {
      for (const tag of row.tags) {
        if (tag.kind === "user" && !seen.has(tag.key)) {
          seen.set(tag.key, { key: tag.key, label: resourceTagLabel(tag, tTags) });
        }
      }
    }
    return [...seen.values()];
  }, [selectableRows, tTags]);

  const actions: BulkAction[] = [
    {
      id: "tag",
      label: t("tag"),
      icon: <Tag />,
      picker: ({ open, onCancel, onPick }) => (
        <BulkTagPicker
          open={open}
          count={count}
          existingTags={existingTags}
          onCancel={onCancel}
          onPick={onPick}
        />
      ),
      run: (slugs, target) => {
        const tag = target ? JSON.parse(target) : null;
        if (!tag) return Promise.resolve({ succeeded: [], failed: [] });
        return bulkTagCollectionsAction(slugs, tag);
      },
    },
    {
      id: "delete",
      label: t("delete"),
      icon: <Trash2 />,
      destructive: true,
      confirm: {
        title: t("confirmDeleteTitle", { count }),
        body: t("confirmDeleteCollectionsBody"),
        confirmLabel: t("delete"),
      },
      run: (slugs) => bulkDeleteCollectionsAction(slugs),
    },
  ];

  return (
    <>
      <CollectionsTable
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
