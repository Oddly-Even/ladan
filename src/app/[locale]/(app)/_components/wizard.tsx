"use client";

/**
 * Shared multi-step wizard chrome — the rail (numbered steps with click-back on
 * completed ones) + the per-step header + a review row. Extracted from the
 * api-key "New grant" dialog so the endpoint create wizard reuses the exact same
 * look. Deliberately i18n-free: callers pass already-translated strings, so the
 * primitive stays reusable across features.
 */
import { Check } from "lucide-react";

import { cn } from "@/lib/utils";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export type WizardStepItem = { value: number; title: string; description: string };

export function WizardRail({
  steps,
  current,
  onStepSelect,
  maxNavigable,
}: {
  steps: WizardStepItem[];
  current: number;
  onStepSelect: (step: number) => void;
  /**
   * Highest step value the operator may jump to by clicking the rail. Defaults to
   * `current - 1` (only already-completed steps are clickable, the original
   * behavior). Pass the furthest-reached step to allow forward jumps too — used by
   * the edit flow, where every step is pre-filled and valid from the start.
   */
  maxNavigable?: number;
}) {
  const navigableThrough = maxNavigable ?? current - 1;
  return (
    <ol className="grid gap-2">
      {steps.map((item, index) => {
        const isActive = item.value === current;
        const isComplete = item.value < current;
        const isNavigable = !isActive && item.value <= navigableThrough;
        const isLast = index === steps.length - 1;
        const content = (
          <>
            <span
              className={cn(
                "mt-0.5 flex size-[26px] items-center justify-center rounded-full border-[1.5px] font-mono text-[12px] font-medium",
                isComplete
                  ? "border-brand bg-brand text-brand-foreground"
                  : isActive
                    ? "border-brand bg-brand-muted text-brand-strong ring-brand-ring ring-[3px]"
                    : "border-border-strong text-muted-foreground",
              )}
            >
              {isComplete ? <Check className="size-3.5" strokeWidth={3} /> : item.value}
            </span>
            <span className="grid min-w-0 gap-0.5">
              <span className="text-sm font-medium">{item.title}</span>
              <span className="text-muted-foreground text-[11px] leading-snug">
                {item.description}
              </span>
            </span>
          </>
        );
        return (
          <li
            key={item.value}
            className={cn("relative rounded-lg", isActive && "bg-background ring-border ring-1")}
          >
            {/* Connector from this dot down to the next — brand once traversed. */}
            {!isLast ? (
              <span
                aria-hidden
                className={cn(
                  "absolute top-9 left-[1.25rem] h-[calc(100%-1rem)] w-[1.5px] -translate-x-1/2",
                  isComplete ? "bg-brand-ring" : "bg-border",
                )}
              />
            ) : null}
            {isNavigable ? (
              <button
                type="button"
                onClick={() => onStepSelect(item.value)}
                className="hover:bg-background/70 focus-visible:ring-brand-ring grid w-full grid-cols-[auto_1fr] gap-3 rounded-lg px-2 py-2 text-left transition-colors focus-visible:ring-[3px] focus-visible:outline-none"
              >
                {content}
              </button>
            ) : (
              <div
                className="grid grid-cols-[auto_1fr] gap-3 px-2 py-2"
                aria-current={isActive ? "step" : undefined}
              >
                {content}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function WizardStepHeader({
  title,
  description,
  indicator,
}: {
  title: string;
  description: string;
  /** Pre-formatted "Step X of Y" string. */
  indicator: string;
}) {
  return (
    // Reserve right padding on every breakpoint so the "Step X of Y" eyebrow never
    // slides under the dialog's close (×), which is absolutely pinned top-right.
    <DialogHeader className="pr-10">
      <div className="flex items-center justify-between gap-3">
        <DialogTitle className="leading-tight">{title}</DialogTitle>
        <span className="text-muted-foreground font-mono text-[10px] tracking-wide whitespace-nowrap uppercase">
          {indicator}
        </span>
      </div>
      <DialogDescription>{description}</DialogDescription>
    </DialogHeader>
  );
}

export function WizardReviewRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid min-w-0 gap-0.5">
      <div className="text-muted-foreground text-[11px]">{label}</div>
      <div className="min-w-0 truncate text-sm font-medium">{value}</div>
    </div>
  );
}
