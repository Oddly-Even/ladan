"use client";

import { Label } from "@/components/ui/label";
import { MunicipalityCombobox } from "@/components/ui/municipality-combobox";
import type { MunicipalityClient } from "@/lib/crawler/open-eplatform/municipalities.client";
import type { McpTemplateParameter } from "@/lib/mcp/templates";

export function MunicipalityField({
  paramKey,
  decl,
  value,
  onChange,
  onPick,
}: {
  paramKey: string;
  decl: Extract<McpTemplateParameter, { type: "municipality" }>;
  value: string;
  onChange: (next: unknown) => void;
  onPick?: (municipality: MunicipalityClient) => void;
}) {
  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={paramKey}>
        {decl.label}
        {decl.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      <MunicipalityCombobox
        id={paramKey}
        value={value}
        onChange={onChange}
        onPick={onPick}
        required={decl.required}
      />
    </div>
  );
}
