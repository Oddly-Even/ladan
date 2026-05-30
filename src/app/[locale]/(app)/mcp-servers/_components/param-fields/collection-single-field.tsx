"use client";

import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { McpTemplateParameter } from "@/lib/mcp/templates";
import type { CollectionOption } from "./types";

/**
 * `collection_single` radio-style picker. Forces one Collection rather than the
 * multi-select of `collection_list`. Used by templates whose tools can't merge
 * ranked results across embedding spaces (e.g. `search_eservices`).
 */
export function CollectionSingleField({
  paramKey,
  decl,
  value,
  collections,
  onChange,
}: {
  paramKey: string;
  decl: Extract<McpTemplateParameter, { type: "collection_single" }>;
  value: string | null;
  collections: CollectionOption[];
  onChange: (next: unknown) => void;
}) {
  const t = useTranslations("McpServers.paramFields");
  return (
    <div className="grid min-w-0 gap-2">
      <Label>
        {decl.label}
        {decl.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      <div className="border-border grid max-h-60 gap-1 overflow-y-auto rounded-md border p-1">
        {collections.length === 0 ? (
          <div className="text-muted-foreground py-6 text-center text-xs">{t("noCollections")}</div>
        ) : (
          collections.map((c) => {
            const isChecked = value === c.slug;
            return (
              <label
                key={c.id}
                className={cn(
                  "flex items-start gap-2 rounded-md px-2 py-1.5 text-sm transition-colors",
                  "hover:bg-surface-2 cursor-pointer",
                )}
              >
                <input
                  type="radio"
                  name={`single-${paramKey}`}
                  checked={isChecked}
                  onChange={() => onChange(c.slug)}
                  className="accent-brand mt-1 size-3.5 shrink-0"
                />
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
    </div>
  );
}
