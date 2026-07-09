import { cn } from "@/lib/utils";

/**
 * Shared presentational atoms for crawl-progress UIs — the determinate/
 * indeterminate bar and the labelled count chip. Used by both the single-run
 * card on the source-detail page and the combined live summary on the crawls
 * index so the two surfaces stay visually identical.
 */

export function ProgressBar({
  indeterminate,
  fillPct = 0,
  fillClass = "bg-brand",
  ariaText,
}: {
  indeterminate: boolean;
  fillPct?: number;
  fillClass?: string;
  ariaText?: string;
}) {
  return (
    <div className="bg-muted h-1.5 w-full overflow-hidden rounded-full">
      {indeterminate ? (
        <div
          role="progressbar"
          aria-valuetext={ariaText}
          className="bg-brand/60 h-full w-full animate-pulse rounded-full"
        />
      ) : (
        <div
          role="progressbar"
          aria-valuenow={fillPct}
          aria-valuemin={0}
          aria-valuemax={100}
          className={cn("h-full rounded-full transition-[width] duration-700", fillClass)}
          style={{ width: `${fillPct}%` }}
        />
      )}
    </div>
  );
}

export function Chip({
  label,
  value,
  muted,
  className,
}: {
  label: string;
  value: string;
  muted?: boolean;
  className?: string;
}) {
  return (
    <span className="flex items-baseline gap-1.5">
      <span className="text-muted-foreground text-[11px] tracking-wide uppercase">{label}</span>
      <span className={cn("font-mono text-[13px]", muted && "text-muted-foreground", className)}>
        {value}
      </span>
    </span>
  );
}
