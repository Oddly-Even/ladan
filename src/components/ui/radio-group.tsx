"use client";

import type { ReactNode } from "react";

import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";

import { cn } from "@/lib/utils";

function RadioGroup({ className, ...props }: RadioGroupPrimitive.Props) {
  return (
    <RadioGroupPrimitive
      data-slot="radio-group"
      className={cn("grid w-full gap-2", className)}
      {...props}
    />
  );
}

function RadioGroupItem({ className, ...props }: RadioPrimitive.Root.Props) {
  return (
    <RadioPrimitive.Root
      data-slot="radio-group-item"
      className={cn(
        "group/radio-group-item peer border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground dark:data-checked:bg-primary relative flex aspect-square size-4 shrink-0 rounded-full border outline-none after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:ring-3 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-3",
        className,
      )}
      {...props}
    >
      <RadioPrimitive.Indicator
        data-slot="radio-group-indicator"
        className="flex size-4 items-center justify-center"
      >
        <span className="bg-primary-foreground absolute top-1/2 left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full" />
      </RadioPrimitive.Indicator>
    </RadioPrimitive.Root>
  );
}

/**
 * Choice-card layout for a radio option: a clickable card wrapping the radio dot
 * plus a title/description block. The card highlights via the Base UI
 * `data-checked` attribute the item sets when selected. Pass `children` for
 * custom content (e.g. badges) instead of, or after, the title/description.
 */
function RadioGroupCard({
  value,
  title,
  description,
  className,
  children,
  ...props
}: Omit<RadioPrimitive.Root.Props, "title"> & {
  /** Omits the native string-only `title` attribute so badges can sit inline. */
  title?: ReactNode;
  description?: ReactNode;
}) {
  return (
    <label
      className={cn(
        "group/radio-card border-input flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm transition-colors",
        "hover:bg-surface-2",
        "has-[[data-checked]]:border-primary has-[[data-checked]]:bg-primary/5",
        "has-[:focus-visible]:border-ring has-[:focus-visible]:ring-ring/50 has-[:focus-visible]:ring-[3px]",
        "has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50",
        className,
      )}
    >
      <RadioGroupItem value={value} className="mt-0.5" {...props} />
      <div className="grid min-w-0 gap-0.5">
        {title ? <span className="font-medium">{title}</span> : null}
        {description ? (
          <span className="text-muted-foreground text-[11px] leading-relaxed">{description}</span>
        ) : null}
        {children}
      </div>
    </label>
  );
}

export { RadioGroup, RadioGroupItem, RadioGroupCard };
