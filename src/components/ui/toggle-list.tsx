"use client";

import * as React from "react";

import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";

/**
 * A list of labelled checkbox rows: title + description, with a disabled state
 * that carries its own reason. One component for every "pick which of these to
 * enable" surface — Ytor, Kunskapsytor, Funktioner, privileged toggles — so the
 * spacing, hit-target, and disabled affordance never drift between them.
 *
 *   <ToggleList>
 *     <ToggleItem checked={…} onCheckedChange={…} title="MCP" description="…" />
 *     <ToggleItem checked={false} disabled disabledReason="Kräver OAuth" … />
 *   </ToggleList>
 */
export function ToggleList({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "divide-border-subtle flex flex-col divide-y [&>*]:py-[13px] [&>*:first-child]:pt-1 [&>*:last-child]:pb-1",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function ToggleItem({
  checked,
  onCheckedChange,
  title,
  description,
  disabled = false,
  disabledReason,
  className,
}: {
  checked: boolean;
  onCheckedChange?: (checked: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  disabled?: boolean;
  /** Shown in place of the description when disabled, explaining why. */
  disabledReason?: React.ReactNode;
  className?: string;
}) {
  const body = disabled && disabledReason ? disabledReason : description;
  return (
    <label
      className={cn(
        "flex items-start gap-3",
        disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer",
        className,
      )}
    >
      <Checkbox
        checked={checked}
        onCheckedChange={(value) => onCheckedChange?.(!!value)}
        disabled={disabled}
        className="mt-0.5"
      />
      <span className="grid min-w-0 gap-0.5">
        <span className="text-foreground flex items-center gap-2 text-[14px] font-semibold">
          {title}
        </span>
        {body ? (
          <span className="text-muted-foreground text-[12.5px] leading-5">{body}</span>
        ) : null}
      </span>
    </label>
  );
}
