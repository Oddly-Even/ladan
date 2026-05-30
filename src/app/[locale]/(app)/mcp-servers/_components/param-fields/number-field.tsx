"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { McpTemplateParameter } from "@/lib/mcp/templates";

export function NumberField({
  paramKey,
  decl,
  value,
  onChange,
}: {
  paramKey: string;
  decl: Extract<McpTemplateParameter, { type: "number" }>;
  value: number | undefined;
  onChange: (next: number | undefined) => void;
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
      <Input
        id={paramKey}
        type="number"
        required={decl.required ?? false}
        min={decl.min}
        max={decl.max}
        value={value === undefined ? "" : value}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === "") {
            onChange(undefined);
            return;
          }
          const n = Number(raw);
          onChange(Number.isFinite(n) ? n : undefined);
        }}
        placeholder={decl.defaultValue !== undefined ? String(decl.defaultValue) : undefined}
      />
    </div>
  );
}
