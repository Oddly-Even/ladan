"use client";

import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";

export type SeverityBucket = "debug" | "info" | "warn" | "error";

/** Severity chip shared by the log list and the trace-detail log section. */
export function SeverityBadge({
  severity,
  severityText,
}: {
  severity: SeverityBucket;
  severityText: string | null;
}) {
  const t = useTranslations("Observability.severity");
  const variant =
    severity === "error" ? "destructive" : severity === "warn" ? "outline" : "secondary";
  return (
    <Badge variant={variant} className="w-fit" title={severityText ?? undefined}>
      {t(severity)}
    </Badge>
  );
}
