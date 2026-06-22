"use client";

import { cn } from "@/lib/utils";
import {
  AUTHORITY_TONES,
  useTierLabel,
  type AuthorityTier,
} from "@/components/authority/tier-badge";
import {
  SENSITIVITY_TONES,
  useSensitivityLabel,
  type SensitivityLevel,
} from "@/components/confidentiality/sensitivity-badge";

/**
 * Read-only "combined classification" summary for a space — the colour-dot
 * values line from the source effect card (`SourceClassificationEditor`), reused
 * at header scale. Authority is the space's low-water mark (its weakest source),
 * sensitivity the high-water mark (its most sensitive), so the pair reads as the
 * space's effective handling rather than two anonymous tags. Each axis carries
 * its tone dot, so even the calm low rungs (`unverified` / `public`) are legible
 * instead of a blank outline pill. Renders only the axes that are present.
 */
export function DerivedClassificationSummary({
  authority,
  sensitivity,
  label,
  title,
  className,
}: {
  authority: AuthorityTier | null;
  sensitivity: SensitivityLevel | null;
  label: string;
  title?: string;
  className?: string;
}) {
  const tierLabel = useTierLabel();
  const sensitivityLabel = useSensitivityLabel();
  if (!authority && !sensitivity) return null;
  return (
    <span className={cn("flex flex-wrap items-center gap-x-2 gap-y-1", className)} title={title}>
      <span className="text-muted-foreground font-mono text-[10px] tracking-[0.08em] uppercase">
        {label}
      </span>
      <span className="text-foreground flex items-center gap-2 text-[13px] font-medium">
        {authority ? (
          <span className="flex items-center gap-1.5">
            <span
              className={cn("size-2 shrink-0 rounded-full", AUTHORITY_TONES[authority].dotClass)}
              aria-hidden
            />
            {tierLabel(authority)}
          </span>
        ) : null}
        {authority && sensitivity ? (
          <span className="text-muted-foreground" aria-hidden>
            ·
          </span>
        ) : null}
        {sensitivity ? (
          <span className="flex items-center gap-1.5">
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                SENSITIVITY_TONES[sensitivity].dotClass,
              )}
              aria-hidden
            />
            {sensitivityLabel(sensitivity)}
          </span>
        ) : null}
      </span>
    </span>
  );
}
