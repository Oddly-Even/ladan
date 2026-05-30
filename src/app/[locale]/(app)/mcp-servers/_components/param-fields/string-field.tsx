"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { McpTemplateParameter } from "@/lib/mcp/templates";

export function StringField({
  paramKey,
  decl,
  value,
  onChange,
}: {
  paramKey: string;
  decl: Extract<McpTemplateParameter, { type: "string" }>;
  value: string;
  onChange: (next: string) => void;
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
        required={decl.required ?? false}
        pattern={decl.pattern}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={decl.defaultValue ?? ""}
      />
    </div>
  );
}
