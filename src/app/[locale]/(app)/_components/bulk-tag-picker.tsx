"use client";

/**
 * Shared pre-run picker for the "tag" bulk action — pick an existing tag or type
 * a new one. Plugs into `BulkActionBar`'s `picker` slot and emits the chosen tag
 * as a JSON `{ key, label }` string `target`, which the action's `run` parses.
 * Used by any list whose rows carry `resource_tag`s (crawls, collections, …).
 */
import * as React from "react";

import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTranslations } from "next-intl";

/** "Customer support" → "customer-support"; the tag key for a freshly typed tag. */
export function slugifyTagKey(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function BulkTagPicker({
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
