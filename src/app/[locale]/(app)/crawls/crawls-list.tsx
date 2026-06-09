"use client";

/**
 * Client wrapper that adds page-scoped bulk selection to the crawl-sources
 * table. Holds the selected-id set, feeds it to both `<CrawlsTable selection>`
 * and `<BulkActionBar>`, and defines the crawl-specific actions (delete, pause,
 * resume, re-run, tag, add-to-collection). Tag + add-to-collection open a small
 * picker first; the rest run straight from the bar.
 */
import * as React from "react";
import { Pause, Play, Plus, RefreshCw, Tag, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { resourceTagLabel } from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { BulkActionBar, type BulkAction } from "@/app/[locale]/(app)/_components/bulk-action-bar";
import {
  bulkDeleteSourcesAction,
  bulkLinkSourcesToCollectionAction,
  bulkPauseSourcesAction,
  bulkResumeSourcesAction,
  bulkTagSourcesAction,
  bulkTriggerRunSourcesAction,
} from "@/app/actions/sources";
import { CrawlsTable, type CrawlRow } from "./crawls-table";

/** "Customer support" → "customer-support"; used as the tag key for a new tag. */
function slugifyTagKey(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function CrawlsList({
  rows,
  allRows,
  availableCollections,
}: {
  /** The current page's rows — what the table renders. */
  rows: CrawlRow[];
  /**
   * Every row matching the current filter across all pages. Backs the bulk
   * bar's "select all N" (the header checkbox only covers the visible page) and
   * gives the actions context (collection slug, tags) for off-page selections.
   * Defaults to the page rows when omitted.
   */
  allRows?: CrawlRow[];
  availableCollections: { slug: string; name: string }[];
}) {
  const t = useTranslations("BulkActions");
  const tTags = useTranslations("ResourceTags");
  const router = useRouter();
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);

  const selectableRows = allRows ?? rows;
  const allIds = React.useMemo(() => selectableRows.map((r) => r.id), [selectableRows]);
  const byId = React.useMemo(() => new Map(selectableRows.map((r) => [r.id, r])), [selectableRows]);
  const count = selectedIds.length;

  // Distinct user tags across all matching rows, offered as quick picks.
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
      id: "rerun",
      label: t("rerun"),
      icon: <RefreshCw />,
      run: (ids) =>
        bulkTriggerRunSourcesAction(
          ids.map((id) => ({
            sourceId: id,
            collectionSlug: byId.get(id)?.linkedCollections[0]?.slug ?? "",
          })),
        ),
    },
    { id: "pause", label: t("pause"), icon: <Pause />, run: (ids) => bulkPauseSourcesAction(ids) },
    {
      id: "resume",
      label: t("resume"),
      icon: <Play />,
      run: (ids) => bulkResumeSourcesAction(ids),
    },
    {
      id: "tag",
      label: t("tag"),
      icon: <Tag />,
      picker: ({ open, onCancel, onPick }) => (
        <TagPicker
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
        return bulkTagSourcesAction(ids, tag);
      },
    },
    {
      id: "move",
      label: t("move"),
      icon: <Plus />,
      picker: ({ open, onCancel, onPick }) => (
        <CollectionPicker
          open={open}
          count={count}
          collections={availableCollections}
          onCancel={onCancel}
          onPick={onPick}
        />
      ),
      run: (ids, target) =>
        target
          ? bulkLinkSourcesToCollectionAction(ids, target)
          : Promise.resolve({ succeeded: [], failed: [] }),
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
      run: (ids) => bulkDeleteSourcesAction(ids),
    },
  ];

  return (
    <>
      <CrawlsTable
        rows={rows}
        selection={{
          selectedIds,
          onChange: setSelectedIds,
          ariaLabel: {
            header: t("selectAll"),
            row: (r) => t("selectRow", { label: r.url }),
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

/** Tag picker — pick an existing tag or type a new one. Emits a JSON `{key,label}`. */
function TagPicker({
  open,
  count,
  existingTags,
  onCancel,
  onPick,
}: {
  open: boolean;
  count: number;
  existingTags: { key: string; label: string }[];
  onCancel: () => void;
  onPick: (target: string) => void;
}) {
  const t = useTranslations("BulkActions");
  const [value, setValue] = React.useState("");

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const label = value.trim();
    if (!label) return;
    onPick(JSON.stringify({ key: slugifyTagKey(label), label }));
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onCancel();
      }}
      title={t("tagPickerTitle", { count })}
      onSubmit={submit}
      submitLabel={t("tagPickerConfirm")}
      submitDisabled={value.trim().length === 0}
    >
      <div className="grid gap-2">
        <Label htmlFor="bulk-tag-input">{t("tagPickerPlaceholder")}</Label>
        <Input
          id="bulk-tag-input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={t("tagPickerPlaceholder")}
          autoFocus
        />
      </div>
      {existingTags.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {existingTags.map((tag) => (
            <Button
              key={tag.key}
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onPick(JSON.stringify(tag))}
            >
              {tag.label}
            </Button>
          ))}
        </div>
      ) : null}
    </FormDialog>
  );
}

/** Collection picker for "add to knowledge space". Emits the chosen slug. */
function CollectionPicker({
  open,
  count,
  collections,
  onCancel,
  onPick,
}: {
  open: boolean;
  count: number;
  collections: { slug: string; name: string }[];
  onCancel: () => void;
  onPick: (target: string) => void;
}) {
  const t = useTranslations("BulkActions");
  const [slug, setSlug] = React.useState("");

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (slug) onPick(slug);
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onCancel();
      }}
      title={t("movePickerTitle", { count })}
      onSubmit={submit}
      submitLabel={t("movePickerConfirm")}
      submitDisabled={slug.length === 0}
    >
      <Select value={slug} onValueChange={(value) => setSlug(value ?? "")}>
        <SelectTrigger>
          <SelectValue>
            {(value) => collections.find((c) => c.slug === value)?.name ?? ""}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {collections.map((collection) => (
            <SelectItem key={collection.slug} value={collection.slug}>
              {collection.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FormDialog>
  );
}
