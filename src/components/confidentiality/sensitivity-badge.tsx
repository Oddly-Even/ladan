"use client";

import { useTranslations } from "next-intl";
import { Lock } from "lucide-react";
import { LabelBadge, type LabelTone } from "@/components/lattice/label-badge";
import { SENSITIVITY_LEVELS, type SensitivityLevel } from "@/lib/confidentiality/levels";

export { SENSITIVITY_LEVELS, type SensitivityLevel };

/**
 * Per-level tone (a caution ramp, low → high): quiet for open/internal content,
 * amber once confidential, red once restricted. The low levels stay calm so a
 * list of mostly-`public` sources doesn't shout; the colour marks what must be
 * handled carefully.
 */
export const SENSITIVITY_TONES: Record<SensitivityLevel, LabelTone> = {
  public: {
    variant: "outline",
    activeClassName: "",
    activeRowClass: "bg-surface-2 text-foreground",
    // Green dot: open content is the safe, freely-shareable end of the ramp.
    dotClass: "bg-success",
  },
  internal: {
    variant: "secondary",
    activeClassName: "data-active:bg-secondary",
    activeRowClass: "bg-secondary text-secondary-foreground",
    dotClass: "bg-muted-foreground/60",
  },
  confidential: {
    variant: "warning",
    activeClassName: "data-active:bg-warning-muted data-active:text-warning",
    activeRowClass: "bg-warning-muted text-warning",
    dotClass: "bg-warning",
  },
  restricted: {
    variant: "destructive",
    activeClassName: "data-active:bg-destructive/10 data-active:text-destructive",
    activeRowClass: "bg-destructive/10 text-destructive",
    dotClass: "bg-destructive",
  },
};

/** Returns a `(level) => localized label` mapper for the `Confidentiality` namespace. */
export function useSensitivityLabel(): (level: SensitivityLevel) => string {
  const t = useTranslations("Confidentiality");
  return (level: SensitivityLevel) => t(`level.${level}`);
}

/**
 * Confidentiality / sensitivity badge, colour-coded by `SENSITIVITY_TONES`. The
 * protected levels (`confidential`, `restricted`) carry a lock.
 */
export function SensitivityBadge({
  level,
  className,
}: {
  level: SensitivityLevel;
  className?: string;
}) {
  const label = useSensitivityLabel();
  const protectedLevel = level === "confidential" || level === "restricted";
  return (
    <LabelBadge
      label={label(level)}
      variant={SENSITIVITY_TONES[level].variant}
      className={className}
      icon={protectedLevel ? <Lock className="size-3" strokeWidth={1.75} /> : null}
    />
  );
}
