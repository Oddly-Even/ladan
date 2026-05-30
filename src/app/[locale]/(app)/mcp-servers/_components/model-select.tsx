"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/** Sentinel for the optional "no selection" item (base-ui needs a real value). */
const CLEAR_VALUE = "__none__";

export type ModelSelectOption = { id: string; label: string };

/**
 * Shared shadcn-based picker for model template params (embedding /
 * completion / rerank). Replaces the raw `<select>` so the design system's
 * Select is used everywhere. Pass `clearLabel` to make it clearable (for
 * optional params like the rerank model); an empty `value` shows the
 * placeholder.
 */
export function ModelSelect({
  id,
  value,
  options,
  placeholder,
  clearLabel,
  required,
  onChange,
}: {
  id?: string;
  value: string;
  options: ModelSelectOption[];
  placeholder: string;
  clearLabel?: string;
  required?: boolean;
  onChange: (id: string) => void;
}) {
  return (
    <Select
      value={value}
      onValueChange={(v) => onChange(v === CLEAR_VALUE ? "" : ((v as string | null) ?? ""))}
      required={required}
    >
      <SelectTrigger id={id} className="w-full min-w-0 overflow-hidden">
        <SelectValue placeholder={placeholder}>
          {(v: unknown) => options.find((o) => o.id === v)?.label ?? placeholder}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {clearLabel ? <SelectItem value={CLEAR_VALUE}>{clearLabel}</SelectItem> : null}
        {options.map((o) => (
          <SelectItem key={o.id} value={o.id}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
