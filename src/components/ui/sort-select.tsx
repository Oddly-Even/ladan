"use client";

import { ArrowUpDown } from "lucide-react";

import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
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
  heading,
  className,
}: {
  value: string;
  onValueChange: (value: string) => void;
  options: SortSelectOption[];
  /** The "Sort by" chrome string (already translated by the caller). */
  label: string;
  /**
   * Optional mono caption shown at the top of the open menu (e.g. "Gruppera
   * efter"). Gives the popover a title without weighting the toolbar chip.
   */
  heading?: string;
  className?: string;
}) {
  const labelFor = (v: string) => options.find((o) => o.value === v)?.label ?? options[0]?.label;

  const items = options.map((option) => (
    <SelectItem
      key={option.value}
      value={option.value}
      // Per the design: rows get a touch more height, the chosen row reads bold
      // and its trailing check is tinted Falu-red (--brand).
      className="[&_svg]:text-brand rounded-sm py-[7px] pl-[9px] data-[selected]:font-semibold"
    >
      {option.label}
    </SelectItem>
  ));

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
          // Open state: brand focus ring + raised surface, mirroring the design's
          // "utfällt läge" trigger (the chevron rotation lives in SelectTrigger).
          "data-[popup-open]:border-border-strong data-[popup-open]:bg-surface-2 data-[popup-open]:ring-brand-ring data-[popup-open]:ring-[3px]",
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
      {/* Anchor below the trigger, left edges aligned, 6px gap. `alignItemWithTrigger`
          off is the actual fix — the Base UI default overlays the menu on top of
          the trigger (native-<select> behaviour) and hides the button. */}
      <SelectContent
        side="bottom"
        align="start"
        sideOffset={6}
        alignItemWithTrigger={false}
        className="border-border shadow-pop min-w-[216px] border p-[5px] ring-0"
      >
        {heading ? (
          <SelectGroup className="p-0">
            <SelectLabel className="text-muted-foreground px-2.5 pt-[7px] pb-[5px] font-mono text-[10.5px] tracking-[0.1em] uppercase">
              {heading}
            </SelectLabel>
            {items}
          </SelectGroup>
        ) : (
          items
        )}
      </SelectContent>
    </Select>
  );
}
