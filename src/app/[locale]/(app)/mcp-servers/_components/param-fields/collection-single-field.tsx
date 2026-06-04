"use client";

import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import type { McpTemplateParameter } from "@/lib/mcp/templates";
import type { CollectionOption } from "./types";

/**
 * `collection_single` radio-style picker. Forces one Collection rather than the
 * multi-select of `collection_list`. Used by templates whose tools can't merge
 * ranked results across embedding spaces (e.g. `search_eservices`).
 */
export function CollectionSingleField({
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
      {collections.length === 0 ? (
        <div className="border-border text-muted-foreground rounded-md border py-6 text-center text-xs">
          {t("noCollections")}
        </div>
      ) : (
        <RadioGroup
          className="max-h-60 gap-1.5 overflow-y-auto"
          value={value ?? undefined}
          onValueChange={(v) => onChange(v)}
        >
          {collections.map((c) => (
            <RadioGroupCard key={c.id} value={c.slug}>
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
            </RadioGroupCard>
          ))}
        </RadioGroup>
      )}
    </div>
  );
}
