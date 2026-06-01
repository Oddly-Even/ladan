"use client";

import { useMemo } from "react";
import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";

import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { McpTemplateParameter } from "@/lib/mcp/templates";
import type { CollectionOption } from "./types";

/**
 * `collection_list` multi-select. Once a Collection is picked, the embedding
 * model is pinned and incompatible Collections gray out (a single kNN can't
 * span embedding spaces). `fillAvailable` makes the picker list grow to fill
 * the panel height (edit dialog); otherwise it caps at a fixed max height
 * (create wizard).
 */
export function CollectionListField({
  paramKey,
  decl,
  value,
  collections,
  fillAvailable = false,
  onChange,
}: {
  paramKey: string;
  decl: Extract<McpTemplateParameter, { type: "collection_list" }>;
  value: string[];
  collections: CollectionOption[];
  fillAvailable?: boolean;
  onChange: (next: string[]) => void;
}) {
  const t = useTranslations("McpServers.paramFields");
  const selected = useMemo(() => new Set(value), [value]);
  const pinnedModelId = useMemo<string | null>(() => {
    if (selected.size === 0) return null;
    return collections.find((c) => selected.has(c.slug))?.embeddingModelId ?? null;
  }, [selected, collections]);

  function toggle(slug: string) {
    const next = new Set(selected);
    if (next.has(slug)) next.delete(slug);
    else next.add(slug);
    onChange([...next]);
  }

  return (
    <div
      className={cn(
        "grid min-w-0 gap-2",
        fillAvailable && "min-h-0 grid-rows-[auto_auto_minmax(0,1fr)_auto]",
      )}
    >
      <div className="flex items-baseline justify-between gap-3">
        <Label htmlFor={paramKey}>
          {decl.label}
          {decl.required ? <span className="text-destructive"> *</span> : null}
        </Label>
        {pinnedModelId ? (
          <span className="text-muted-foreground text-right text-[11px]">
            {t("pinnedTo")}{" "}
            <span className="font-mono">
              {collections.find((c) => c.embeddingModelId === pinnedModelId)?.modelName ?? ""}
            </span>
          </span>
        ) : null}
      </div>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      <div
        className={cn(
          // content-start: keep auto rows packed at the top. Without it a grid's
          // align-content defaults to `stretch`, so a few items get spread to
          // fill the panel height instead of forming a compact scrollable list.
          "border-border grid content-start gap-1 overflow-y-auto rounded-md border p-1",
          fillAvailable ? "min-h-0" : "max-h-60",
        )}
      >
        {collections.length === 0 ? (
          <div className="text-muted-foreground py-6 text-center text-xs">{t("noCollections")}</div>
        ) : (
          collections.map((c) => {
            const isChecked = selected.has(c.slug);
            const incompatible =
              pinnedModelId !== null && c.embeddingModelId !== pinnedModelId && !isChecked;
            return (
              <label
                key={c.id}
                className={cn(
                  "flex items-start gap-2 rounded-md px-2 py-1.5 text-sm transition-colors",
                  incompatible
                    ? "cursor-not-allowed opacity-50"
                    : "hover:bg-surface-2 cursor-pointer",
                )}
                title={incompatible ? t("incompatibleCollectionTitle") : undefined}
              >
                <CheckboxPrimitive.Root
                  checked={isChecked}
                  disabled={incompatible}
                  onCheckedChange={() => toggle(c.slug)}
                  className={cn(
                    "border-border bg-background mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border transition-colors",
                    "data-checked:border-brand data-checked:bg-brand",
                    "focus-visible:ring-brand-ring focus-visible:ring-[3px] focus-visible:outline-none",
                    incompatible && "pointer-events-none",
                  )}
                >
                  <CheckboxPrimitive.Indicator className="text-brand-foreground">
                    <Check className="size-3" strokeWidth={3} />
                  </CheckboxPrimitive.Indicator>
                </CheckboxPrimitive.Root>
                <div className="grid min-w-0 gap-0.5">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{c.name}</span>
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {c.dim}d
                    </Badge>
                  </div>
                  <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 font-mono text-[11px]">
                    <span>{c.slug}</span>
                    <span aria-hidden>·</span>
                    <span>{c.modelName}</span>
                  </div>
                </div>
              </label>
            );
          })
        )}
      </div>
      <p className="text-muted-foreground text-[11px]">
        {decl.minItems
          ? t("selectedCountMin", { count: selected.size, minItems: decl.minItems })
          : t("selectedCount", { count: selected.size })}
      </p>
    </div>
  );
}
