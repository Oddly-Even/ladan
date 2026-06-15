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
 * the same control reads identically on every list. Styled as a `.chipbtn` to
 * sit beside the facet filter chips in `ListFilterControls`; the leading arrows
 * + the muted "<label>:" with a bold value make it read as a sort affordance
 * rather than a filter.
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
      <SelectTrigger
        aria-label={label}
        className={cn(
          // `data-[size=default]:h-auto` beats the SelectTrigger's default
          // `data-[size=default]:h-8` (a bare `h-auto` can't, different variant
          // key), so our own `py-[9px]` sets the height — matching the search
          // box and facet chips on the toolbar row.
          "text-fg-2 bg-card border-border h-auto gap-[7px] rounded-lg px-[13px] py-[9px] text-[13px] data-[size=default]:h-auto",
          className,
        )}
      >
        <ArrowUpDown className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
        <SelectValue>
          {(v: unknown) => (
            <span className="truncate">
              <span className="text-muted-foreground">{label}: </span>
              <b className="text-foreground font-semibold">{labelFor((v as string) ?? value)}</b>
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
