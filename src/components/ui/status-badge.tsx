import { Check } from "lucide-react";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

/**
 * The single source of truth for status across the operator console. One scale,
 * one set of tokens, so a green dot means "good" and a red dot means "bad"
 * everywhere — "Aktiv" on the access list, queue health on the dashboard,
 * insight severities, "1 aktiv" in the catalog all map to the same four tones.
 *
 *   positive → success token   (in sync, active, addressed, OK)
 *   warning  → warning token    (needs attention, paused-soon, weak signal)
 *   negative → destructive token (revoked, failed, zero-hit, error)
 *   neutral  → secondary/muted   (dismissed, off, never-used)
 *
 * Two appearances share the scale:
 *   - "soft" (default): a filled soft Badge with a leading dot/check. Use in
 *     status columns and system-status lists where the badge is the cell.
 *   - "dot": a quiet inline dot + label with no fill. Use in dense rows where a
 *     filled pill would be too loud (e.g. the access-list status column).
 */
export type StatusTone = "positive" | "warning" | "negative" | "neutral";

type StatusAppearance = "soft" | "dot";
type StatusIndicator = "dot" | "check" | "none";

const badgeVariant = {
  positive: "success",
  warning: "warning",
  negative: "destructive",
  neutral: "secondary",
} as const;

// Dot fill per tone — used both as the standalone dot (in "dot" appearance) and
// the leading dot inside a soft badge.
const dotClass: Record<StatusTone, string> = {
  positive: "bg-success",
  warning: "bg-warning",
  negative: "bg-destructive",
  neutral: "bg-faint",
};

// Active (positive) gets the spec's soft glow ring around the dot; other tones
// stay flat so "good" reads as the only lit state (the ladan-design skill status).
const dotRingClass: Record<StatusTone, string> = {
  positive: "shadow-[0_0_0_3px_var(--success-muted)]",
  warning: "",
  negative: "",
  neutral: "",
};

// Plain-text label colour for the quiet "dot" appearance.
const dotLabelClass: Record<StatusTone, string> = {
  positive: "text-foreground",
  warning: "text-warning",
  negative: "text-destructive",
  neutral: "text-muted-foreground",
};

export function StatusBadge({
  tone,
  appearance = "soft",
  indicator = "dot",
  className,
  children,
}: {
  tone: StatusTone;
  appearance?: StatusAppearance;
  /** Leading glyph: a colour dot (default), a check (resolved), or nothing. */
  indicator?: StatusIndicator;
  className?: string;
  children: React.ReactNode;
}) {
  const lead =
    indicator === "check" ? (
      <Check className="size-3 shrink-0" aria-hidden />
    ) : indicator === "dot" ? (
      <span
        aria-hidden
        className={cn("size-[7px] shrink-0 rounded-full", dotClass[tone], dotRingClass[tone])}
      />
    ) : null;

  if (appearance === "dot") {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-[7px] text-[13px] whitespace-nowrap",
          dotLabelClass[tone],
          className,
        )}
      >
        {lead}
        {children}
      </span>
    );
  }

  return (
    <Badge variant={badgeVariant[tone]} className={cn("gap-1", className)}>
      {lead}
      {children}
    </Badge>
  );
}
