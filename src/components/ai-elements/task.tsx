"use client";

/**
 * Adapted from AI SDK Elements' `task` component: the project's Base UI
 * `Collapsible` + `cn` (no Radix/`@repo/shadcn-ui`), and the trigger title is a
 * prop the caller translates (the playground is a localized surface). Renders
 * the playground's plan/progress steps as a collapsible task list.
 */
import type { ComponentProps, ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

export type TaskProps = ComponentProps<typeof Collapsible>;

export function Task({ className, ...props }: TaskProps) {
  return (
    <Collapsible
      defaultOpen
      className={cn("bg-muted/40 w-full min-w-0 rounded-md border text-[12px]", className)}
      {...props}
    />
  );
}

export type TaskTriggerProps = {
  /** Leading status icon (spinner / list icon), not localized. */
  icon: ReactNode;
  /** Translated task title. */
  title: string;
  /** Whether to show the chevron (only when there is content to expand). */
  expandable?: boolean;
};

export function TaskTrigger({ icon, title, expandable = true }: TaskTriggerProps) {
  return (
    <CollapsibleTrigger className="group flex w-full items-center gap-2 px-2.5 py-1.5 text-left">
      {icon}
      <span className="font-medium">{title}</span>
      {expandable ? (
        <ChevronDownIcon className="text-muted-foreground ml-auto size-3.5 shrink-0 transition-transform group-aria-expanded:rotate-180" />
      ) : null}
    </CollapsibleTrigger>
  );
}

export type TaskContentProps = ComponentProps<typeof CollapsibleContent>;

export function TaskContent({ className, ...props }: TaskContentProps) {
  return <CollapsibleContent className={cn("grid gap-1.5 px-2.5 pb-2.5", className)} {...props} />;
}

export type TaskItemProps = ComponentProps<"div">;

export function TaskItem({ className, ...props }: TaskItemProps) {
  return (
    <div
      className={cn("text-muted-foreground flex items-center gap-1.5 text-[11px]", className)}
      {...props}
    />
  );
}
