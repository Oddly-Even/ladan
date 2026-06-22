"use client";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

export type SegmentedOption<T extends string> = {
  value: T;
  label: React.ReactNode;
  disabled?: boolean;
  /**
   * Extra classes for this option's trigger, e.g. a `data-active:bg-*` tone so
   * the selected segment is colour-coded instead of the default white pill.
   */
  className?: string;
};

/**
 * A segmented pill toggle — the muted track with a white, shadowed active
 * segment. It is the `Tabs` default-variant look factored out as a plain
 * value/onValueChange control (no tab panels), so a stateless 2–3 way switch
 * (time window, mode A/B, source default vs. custom) renders identically to
 * the tabs everywhere else instead of each spot hand-rolling its own pill or
 * dark-fill toggle. For tab + panel UIs keep using `Tabs`/`TabsContent`
 * directly; this is only for the control.
 */
export function SegmentedToggle<T extends string>({
  value,
  onValueChange,
  options,
  orientation = "horizontal",
  className,
  listClassName,
  "aria-label": ariaLabel,
}: {
  value: T;
  onValueChange: (value: T) => void;
  options: SegmentedOption<T>[];
  /** Vertical stacks the segments as full-width rows — fits narrow rails. */
  orientation?: "horizontal" | "vertical";
  className?: string;
  /** Extra classes for the track (e.g. `w-full` so segments fill the width). */
  listClassName?: string;
  "aria-label"?: string;
}) {
  return (
    <Tabs
      value={value}
      onValueChange={(v) => v && onValueChange(v as T)}
      orientation={orientation}
      className={className}
    >
      <TabsList aria-label={ariaLabel} className={listClassName}>
        {options.map((o) => (
          <TabsTrigger key={o.value} value={o.value} disabled={o.disabled} className={o.className}>
            {o.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
