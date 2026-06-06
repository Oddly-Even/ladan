"use client";

import { ArrowUpDown } from "lucide-react";

import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type SortSelectOption = { value: string; label: string };

/**
 * The shared sort-by control. Controlled and transport-agnostic — it knows
 * nothing about whether the selection lives in the URL or component state, so
 * the same control reads identically on every list. Styled to sit beside the
 * dashed facet buttons in `ListFilterControls`; the leading arrows + the
 * "<label>: <option>" value render make it read as a sort affordance rather
 * than a filter.
 */
export function SortSelect({
  value,
  onValueChange,
  options,
  label,
  className,
}: {
  value: string;
  onValueChange: (value: string) => void;
  options: SortSelectOption[];
  /** The "Sort by" chrome string (already translated by the caller). */
  label: string;
  className?: string;
}) {
  const labelFor = (v: string) => options.find((o) => o.value === v)?.label ?? options[0]?.label;

  return (
    <Select value={value} onValueChange={(v) => v && onValueChange(v)}>
      <SelectTrigger size="sm" aria-label={label} className={cn("border-dashed", className)}>
        <ArrowUpDown className="size-3.5 shrink-0" aria-hidden />
        <SelectValue>
          {(v: unknown) => (
            <span className="truncate">
              <span className="text-muted-foreground">{label}: </span>
              {labelFor((v as string) ?? value)}
            </span>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="start">
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
