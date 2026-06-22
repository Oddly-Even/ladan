"use client";

import { useTranslations } from "next-intl";
import { Lock } from "lucide-react";
import { LabelBadge } from "@/components/lattice/label-badge";
import { SENSITIVITY_LEVELS, type SensitivityLevel } from "@/lib/confidentiality/levels";

export { SENSITIVITY_LEVELS, type SensitivityLevel };

/** Returns a `(level) => localized label` mapper for the `Confidentiality` namespace. */
export function useSensitivityLabel(): (level: SensitivityLevel) => string {
  const t = useTranslations("Confidentiality");
  return (level: SensitivityLevel) => t(`level.${level}`);
}

/**
 * Confidentiality / sensitivity badge. The protected levels (`confidential`,
 * `restricted`) carry a lock; lower levels read as quiet chrome so a list of
 * mostly-`public` sources doesn't shout.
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
      className={className}
      icon={protectedLevel ? <Lock className="size-3" strokeWidth={1.75} /> : null}
    />
  );
}
