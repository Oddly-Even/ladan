import type { ReactNode } from "react";
import type { VariantProps } from "class-variance-authority";
import { Badge, badgeVariants } from "@/components/ui/badge";

export type BadgeVariant = NonNullable<VariantProps<typeof badgeVariants>["variant"]>;

/**
 * Per-value tone for an ordered-label axis (authority tier, sensitivity level).
 * One source of truth read by three surfaces: `variant` colours the read-only
 * badge, `activeClassName` (a `data-active:*` string) tints the selected segment
 * in the horizontal toggle, `activeRowClass` (plain classes) tints the selected
 * row in the compact vertical list, and `dotClass` colours the leading dot.
 */
export type LabelTone = {
  variant: BadgeVariant;
  activeClassName: string;
  activeRowClass: string;
  dotClass: string;
};

/**
 * Generic badge for an ordered-label value (authority tier, sensitivity level,
 * model locality, …). Defaults to the quiet `outline` look; per-axis badges pass
 * a `variant` from their tone map so the meaningful rungs carry colour while the
 * low ones stay calm chrome.
 */
export function LabelBadge({
  label,
  icon,
  variant = "outline",
  className,
}: {
  label: string;
  icon?: ReactNode;
  variant?: BadgeVariant;
  className?: string;
}) {
  return (
    <Badge variant={variant} className={className}>
      {icon}
      {label}
    </Badge>
  );
}
