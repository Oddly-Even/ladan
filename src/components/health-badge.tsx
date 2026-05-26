"use client";

import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import type { SourceHealthKind } from "@/lib/health/source-health";

/**
 * Visual rendering of `SourceHealth.kind`. Pure presentation — the caller
 * computes the kind via `computeSourceHealth()` and hands it in.
 *
 *   ok        → no badge (a healthy source is implicit; passing this kind
 *               returns null so callers can render unconditionally).
 *   partial   → warning (amber)
 *   overdue   → destructive (red) — sweep is broken or queue is jammed
 *   stuck     → destructive (red) — worker died mid-run
 *   never-run → outline (muted) — neutral, just informational
 */
export function HealthBadge({
  kind,
  reason,
  className,
}: {
  kind: SourceHealthKind;
  reason?: string;
  className?: string;
}) {
  const t = useTranslations("Health.badges");
  if (kind === "ok") return null;

  const label =
    kind === "paused"
      ? t("paused")
      : kind === "partial"
        ? t("partial")
        : kind === "overdue"
          ? t("overdue")
          : kind === "stuck"
            ? t("stuck")
            : t("neverRun");
  const variant: "warning" | "destructive" | "outline" | "secondary" =
    kind === "paused"
      ? "secondary"
      : kind === "partial"
        ? "warning"
        : kind === "never-run"
          ? "outline"
          : "destructive";

  return (
    <Badge variant={variant} className={className} title={reason}>
      {label}
    </Badge>
  );
}
