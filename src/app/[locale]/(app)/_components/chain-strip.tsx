import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2, ChevronRight, CircleDashed, Loader2 } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/** Shared mono eyelabel — same treatment as the grant detail's räckviddsremsa. */
export const EYELABEL_CLASS =
  "text-muted-foreground shrink-0 font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase";

export type ChainCellTone = "ok" | "progress" | "warning" | "muted";

export type ChainCellDef = {
  key: string;
  /** Mono eyelabel above the status line, e.g. "KÄLLOR · 1". Full variant only. */
  eyebrow?: string;
  /**
   * Leading status icon; omit to get the tone's default
   * (check/spinner/warning/dashed); pass `null` for none — the illustrative
   * cell shape (eyebrow + value) used when the strip teaches the chain rather
   * than reports live state.
   */
  icon?: ReactNode | null;
  /** The status line, e.g. "Inte levererad". */
  line: string;
  /** Muted explainer under the line, e.g. "Ytan syns inte i något verktyg än." */
  subline?: string;
  tone: ChainCellTone;
  /** Makes the status line a link into the cell's plane page. */
  href?: string;
  /**
   * Inline CTA (Button-as-Link, dialog trigger). Full variant only. Rendered on
   * the subline's row so the cell keeps its neighbors' height; on the
   * warning-emphasized cell it gets its own row instead.
   */
  action?: ReactNode;
  /**
   * Cell emphasis: `warning` = the FIRST broken link in the chain (warm box,
   * meant to stand taller); `current` = the "you are here" cell on strips
   * scoped to one object (brand ring, otherwise a regular cell).
   */
  emphasis?: "warning" | "current";
};

const TONE_LINE: Record<ChainCellTone, string> = {
  ok: "text-foreground",
  progress: "text-foreground",
  warning: "text-warning",
  muted: "text-muted-foreground",
};

function defaultIcon(tone: ChainCellTone, compact: boolean) {
  const size = compact ? "size-3.5" : "size-4";
  switch (tone) {
    case "ok":
      return <CheckCircle2 aria-hidden className={cn("text-success shrink-0", size)} />;
    case "progress":
      return (
        <Loader2 aria-hidden className={cn("text-muted-foreground shrink-0 animate-spin", size)} />
      );
    case "warning":
      return <AlertTriangle aria-hidden className={cn("text-warning shrink-0", size)} />;
    case "muted":
      return <CircleDashed aria-hidden className={cn("text-faint shrink-0", size)} />;
  }
}

/**
 * The chain strip — the product's mental model (källa → kunskapsyta → åtkomst
 * → verktyg) as one visible, clickable object. Purely presentational: callers
 * pass pre-translated text, tone per link, and ready-made actions, so the same
 * primitive backs the instance-wide strip on Översikt, the per-yta strip on the
 * collection page, and the wizard's compact mini-chain. State is always
 * conveyed by icon + text, never color alone.
 *
 * The row WRAPS at narrow width — no inner scroll (a scrollable strip invites
 * stray elastic scrolling and macOS scrollbars would draw over the cells).
 */
export function ChainStrip({
  cells,
  variant = "full",
  "aria-label": ariaLabel,
  className,
}: {
  cells: ChainCellDef[];
  /**
   * `compact` = the wizard mini-chain: bare row, icons + lines only. `bare` =
   * full cells without the Card frame, for hosts that provide their own
   * surface (empty states, dialogs).
   */
  variant?: "full" | "compact" | "bare";
  "aria-label": string;
  className?: string;
}) {
  const compact = variant === "compact";

  // Row normalization: if ANY cell has an eyebrow/subline, every cell reserves
  // that row (typography-matched placeholder), so all cells share one three-row
  // skeleton and their texts align across the strip — otherwise the centered
  // flex row staggers a 2-row cell against its 3-row neighbors. The
  // warning-emphasized cell opts out: its box is meant to stand taller.
  const reserveEyebrow = !compact && cells.some((c) => c.eyebrow);
  const reserveSubline =
    !compact && cells.some((c) => c.subline || (c.action && c.emphasis !== "warning"));

  const list = (
    <ol
      aria-label={ariaLabel}
      className={cn(
        "flex flex-wrap items-center",
        compact ? "gap-x-2 gap-y-1" : "gap-x-2.5 gap-y-2",
        className,
      )}
    >
      {cells.map((cell, index) => (
        <li key={cell.key} className="flex min-w-0 items-center gap-x-2.5">
          {index > 0 ? (
            <ChevronRight
              aria-hidden
              className={cn("text-faint shrink-0", compact ? "size-3" : "size-3.5")}
              strokeWidth={1.75}
            />
          ) : null}
          <ChainCell
            cell={cell}
            compact={compact}
            reserveEyebrow={reserveEyebrow}
            reserveSubline={reserveSubline}
          />
        </li>
      ))}
    </ol>
  );

  if (variant !== "full") return list;
  return <Card className="px-4 py-3">{list}</Card>;
}

function ChainCell({
  cell,
  compact,
  reserveEyebrow,
  reserveSubline,
}: {
  cell: ChainCellDef;
  compact: boolean;
  reserveEyebrow: boolean;
  reserveSubline: boolean;
}) {
  const warn = cell.emphasis === "warning";
  const icon = cell.icon === null ? null : (cell.icon ?? defaultIcon(cell.tone, compact));

  const line = (
    <span
      className={cn(
        "flex min-w-0 items-center gap-1.5 font-medium",
        compact ? "text-[12px]" : "text-[13px]",
        TONE_LINE[cell.tone],
      )}
    >
      {icon}
      <span className="truncate">{cell.line}</span>
    </span>
  );

  if (compact) {
    return cell.href ? (
      <Link href={cell.href} className="underline-offset-4 hover:underline">
        {line}
      </Link>
    ) : (
      line
    );
  }

  return (
    <span
      className={cn(
        "grid min-w-0 content-start gap-0.5",
        warn && "bg-warning-muted/30 ring-warning/30 rounded-lg px-3 py-2 ring-1",
        cell.emphasis === "current" && "ring-brand/35 rounded-lg px-3 py-2 ring-1",
      )}
    >
      {cell.eyebrow ? (
        <span className={EYELABEL_CLASS}>{cell.eyebrow}</span>
      ) : reserveEyebrow ? (
        <span aria-hidden className={EYELABEL_CLASS}>
          {"\u00A0"}
        </span>
      ) : null}
      {cell.href ? (
        <Link href={cell.href} className="rounded-sm underline-offset-4 hover:underline">
          {line}
        </Link>
      ) : (
        line
      )}
      {/* The action shares the subline's row so a regular cell stays three rows
          tall like its neighbors. Only the warning-emphasized cell stacks the
          action on its own row — that box is meant to stand taller. Keep
          shared-row actions text-sized (links, not buttons) or they re-stagger
          the strip. */}
      {cell.subline || (cell.action && !warn) ? (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          {cell.subline ? (
            <span className="text-muted-foreground text-[12px] leading-snug">{cell.subline}</span>
          ) : null}
          {!warn && cell.action ? cell.action : null}
        </span>
      ) : reserveSubline && !warn ? (
        <span aria-hidden className="text-[12px] leading-snug">
          {"\u00A0"}
        </span>
      ) : null}
      {warn && cell.action ? <span className="pt-1.5">{cell.action}</span> : null}
    </span>
  );
}
