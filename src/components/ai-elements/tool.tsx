"use client";

/**
 * Adapted from AI SDK Elements' `tool` component. Changes from upstream:
 *   - imports the project's own Base UI `Collapsible` + `Badge` and `cn`
 *     (no Radix, no `@repo/shadcn-ui` alias);
 *   - user-facing labels (status text, the input section heading) are props so
 *     the caller passes next-intl translations — the playground is a localized
 *     `[locale]` surface, and the upstream Element hardcodes English;
 *   - input renders via the project's lightweight `CodeBlock` (no shiki).
 * Status ICONS stay internal (not localized). Consumes the AI SDK's
 * `DynamicToolUIPart` / `ToolUIPart` shape the chat stream already produces.
 */
import type { ComponentProps, ReactNode } from "react";
import type { DynamicToolUIPart, ToolUIPart } from "ai";
import {
  CheckCircleIcon,
  ChevronDownIcon,
  CircleIcon,
  ClockIcon,
  WrenchIcon,
  XCircleIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { CodeBlock } from "./code-block";

export type ToolPart = ToolUIPart | DynamicToolUIPart;
export type ToolState = ToolPart["state"];

export type ToolProps = ComponentProps<typeof Collapsible>;

export function Tool({ className, ...props }: ToolProps) {
  return <Collapsible className={cn("w-full min-w-0 rounded-md border", className)} {...props} />;
}

const statusIcons: Record<ToolState, ReactNode> = {
  "approval-requested": <ClockIcon className="text-warning size-3.5" />,
  "approval-responded": <CheckCircleIcon className="text-primary size-3.5" />,
  "input-streaming": <CircleIcon className="text-muted-foreground size-3.5" />,
  "input-available": <ClockIcon className="text-warning size-3.5 animate-pulse" />,
  "output-available": <CheckCircleIcon className="text-success size-3.5" />,
  "output-denied": <XCircleIcon className="text-warning size-3.5" />,
  "output-error": <XCircleIcon className="text-destructive size-3.5" />,
};

export type ToolHeaderProps = {
  /** Human tool label (MCP `title`), falling back to the tool name. */
  title: string;
  state: ToolState;
  /** Already-translated status label for the badge. */
  statusLabel: string;
  /** When set (>1), a "×N" multiplier shown after the title for a collapsed run. */
  count?: number;
  /** Screen-reader phrase for `count` (e.g. "3 calls"); visually the "×N" suffices. */
  countLabel?: string;
  className?: string;
};

export function ToolHeader({
  title,
  state,
  statusLabel,
  count,
  countLabel,
  className,
}: ToolHeaderProps) {
  return (
    <CollapsibleTrigger
      className={cn(
        "group flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[12px]",
        className,
      )}
    >
      <WrenchIcon className="text-muted-foreground size-3.5 shrink-0" />
      <span className="min-w-0 truncate font-medium">{title}</span>
      {count && count > 1 ? (
        <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
          <span aria-hidden>×{count}</span>
          {countLabel ? <span className="sr-only">{countLabel}</span> : null}
        </span>
      ) : null}
      <Badge variant="secondary" className="ml-auto gap-1 rounded-full text-[10px]">
        {statusIcons[state]}
        {statusLabel}
      </Badge>
      <ChevronDownIcon className="text-muted-foreground size-3 shrink-0 transition-transform group-aria-expanded:rotate-180" />
    </CollapsibleTrigger>
  );
}

export type ToolContentProps = ComponentProps<typeof CollapsibleContent>;

export function ToolContent({ className, ...props }: ToolContentProps) {
  return <CollapsibleContent className={cn("grid gap-2 px-2.5 pb-2.5", className)} {...props} />;
}

export type ToolInputProps = {
  /** Translated heading for the parameters section. */
  label: string;
  input: unknown;
};

export function ToolInput({ label, input }: ToolInputProps) {
  return (
    <div className="grid gap-1">
      <span className="text-muted-foreground text-[11px]">{label}</span>
      <CodeBlock code={JSON.stringify(input ?? {}, null, 2)} language="json" />
    </div>
  );
}
