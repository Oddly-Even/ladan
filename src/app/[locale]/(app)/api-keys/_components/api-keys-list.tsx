"use client";

/**
 * Client wrapper adding page-scoped bulk selection to the grants table.
 * Bulk actions: tag (shared picker — replaces a grant's tags wholesale, same
 * semantics as the single-grant tag editor), revoke, and delete. Selection is
 * page-scoped only: the list is server-paginated, so the matching ids across
 * other pages are never in the client.
 */
import * as React from "react";
import { ShieldOff, Tag, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { BulkActionBar, type BulkAction } from "@/app/[locale]/(app)/_components/bulk-action-bar";
import { BulkTagPicker } from "@/app/[locale]/(app)/_components/bulk-tag-picker";
import {
  bulkDeleteApiKeysAction,
  bulkRevokeApiKeysAction,
  bulkTagApiKeysAction,
} from "@/app/actions/api-keys";
import { ApiKeysTable, type ApiKeyTableRow } from "./api-keys-table";

export function ApiKeysList({ rows }: { rows: ApiKeyTableRow[] }) {
  const t = useTranslations("BulkActions");
  const router = useRouter();
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);
  const count = selectedIds.length;

  const existingTags = React.useMemo(() => {
    const seen = new Map<string, { key: string; label: string }>();
    for (const row of rows) {
      for (const tag of row.tags) {
        if (!seen.has(tag.key)) seen.set(tag.key, tag);
      }
    }
    return [...seen.values()];
  }, [rows]);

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
      run: (ids, target) => {
        const tag = target ? (JSON.parse(target) as { key: string; label: string }) : null;
        if (!tag) return Promise.resolve({ succeeded: [], failed: [] });
        return bulkTagApiKeysAction(ids, tag.label);
      },
    },
    {
      id: "revoke",
      label: t("revoke"),
      icon: <ShieldOff />,
      confirm: {
        title: t("confirmRevokeTitle", { count }),
        body: t("confirmRevokeApiKeysBody"),
        confirmLabel: t("revoke"),
      },
      run: (ids) => bulkRevokeApiKeysAction(ids),
    },
    {
      id: "delete",
      label: t("delete"),
      icon: <Trash2 />,
      destructive: true,
      confirm: {
        title: t("confirmDeleteTitle", { count }),
        body: t("confirmDeleteApiKeysBody"),
        confirmLabel: t("delete"),
      },
      run: (ids) => bulkDeleteApiKeysAction(ids),
    },
  ];

  return (
    <>
      <ApiKeysTable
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
