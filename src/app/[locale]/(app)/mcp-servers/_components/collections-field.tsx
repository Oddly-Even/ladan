"use client";

/**
 * The form's data-source picker (kunskapsytor) — a scrollable checkbox list
 * with the parameter's description shown inline and a selected-count readout,
 * shared by the create wizard's step 2 and the endpoint detail card. Handles
 * both `collection_list` (multi) and `collection_single` declarations with the
 * same row UI.
 */
import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { getTemplateParameterOperatorCopy } from "./template-operator-copy";
import type { McpTemplateParameter } from "@/lib/mcp/templates";

export type TemplateCollectionOption = { slug: string; name: string };

export function CollectionsField({
  templateId,
  paramKey,
  decl,
  value,
  onChange,
  options,
  disabled,
}: {
  templateId: string;
  paramKey: string;
  decl: McpTemplateParameter;
  value: unknown;
  onChange: (value: unknown) => void;
  options: TemplateCollectionOption[];
  disabled?: boolean;
}) {
  const tp = useTranslations("McpServers.templateParameters");
  const tc = useTranslations("McpServers.config");
  const copy = getTemplateParameterOperatorCopy(tp, templateId, paramKey, decl);

  const multi = decl.type === "collection_list";
  const selected = new Set(
    Array.isArray(value)
      ? (value as unknown[]).filter((s): s is string => typeof s === "string")
      : typeof value === "string" && value
        ? [value]
        : [],
  );

  function toggle(slug: string, checked: boolean) {
    if (!multi) {
      onChange(checked ? slug : "");
      return;
    }
    const next = new Set(selected);
    if (checked) next.add(slug);
    else next.delete(slug);
    onChange([...next]);
  }

  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <Label>{copy.label}</Label>
        {selected.size > 0 ? (
          <span className="text-muted-foreground text-[11px] tabular-nums">
            {tc("collectionsSelectedCount", { count: selected.size })}
          </span>
        ) : null}
      </div>
      {copy.description ? (
        <p className="text-muted-foreground text-[12px] leading-snug">{copy.description}</p>
      ) : null}
      <div
        role="group"
        aria-label={copy.label}
        className="border-input max-h-56 overflow-y-auto rounded-md border p-1.5"
      >
        {options.length === 0 ? (
          <p className="text-muted-foreground px-2 py-1.5 text-[12px]">{tc("noCollections")}</p>
        ) : (
          <div className="grid gap-0.5">
            {options.map((col) => (
              <label
                key={col.slug}
                className="hover:bg-muted/50 flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-[13px]"
              >
                <Checkbox
                  checked={selected.has(col.slug)}
                  disabled={disabled}
                  onCheckedChange={(checked) => toggle(col.slug, checked === true)}
                />
                <span className="truncate">{col.name}</span>
                <Badge
                  variant="outline"
                  className="text-muted-foreground ml-auto shrink-0 px-1.5 font-mono text-[10px]"
                >
                  {col.slug}
                </Badge>
              </label>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
