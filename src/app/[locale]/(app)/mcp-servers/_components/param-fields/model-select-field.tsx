"use client";

import { Label } from "@/components/ui/label";
import { ModelSelect, type ModelSelectOption } from "../model-select";
import type { McpTemplateParameter } from "@/lib/mcp/templates";

/**
 * Generic picker for the prop-threaded model params (`embedding_model_single`,
 * `completion_model_single`). The dispatcher maps each provider's option list
 * into `{ id, label }` and resolves the empty/placeholder copy, so this stays
 * agnostic to which model role it renders. Rerank is separate — it self-fetches
 * its option list (see `rerank-model-single-field`).
 */
export function ModelSelectField({
  paramKey,
  decl,
  value,
  options,
  emptyMessage,
  placeholder,
  onChange,
}: {
  paramKey: string;
  decl: Extract<
    McpTemplateParameter,
    { type: "embedding_model_single" | "completion_model_single" }
  >;
  value: string;
  options: ModelSelectOption[];
  emptyMessage: string;
  placeholder: string;
  onChange: (id: string) => void;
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
      {options.length === 0 ? (
        <p className="text-destructive text-[11px]">{emptyMessage}</p>
      ) : (
        <ModelSelect
          id={paramKey}
          value={value}
          options={options}
          placeholder={placeholder}
          required={decl.required ?? false}
          onChange={onChange}
        />
      )}
    </div>
  );
}
