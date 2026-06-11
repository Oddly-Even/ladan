"use client";

import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";

export type RunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

/**
 * Color-coded status pill for a `crawl_run`. The visual key:
 *
 *   completed (ok)      → success (green)
 *   completed (partial) → warning (amber) — non-ok termination reason
 *   failed              → destructive (red)
 *   running             → soft brand (violet)
 *   queued              → outline muted
 *
 * Used on both the Collection-page SourceCard's "Recent runs" inline list
 * AND the Source detail page's full Run history. Shared component keeps
 * the two surfaces visually consistent.
 */
export function RunStatusPill({
  status,
  terminationReason,
}: {
  status: RunStatus;
  terminationReason: string | null;
}) {
  const t = useTranslations("RunStatus");
  if (status === "completed") {
    // `sitemap_unchanged` is a healthy short-circuit and legacy rows have
    // null — both stay green, mirroring computeSourceHealth's partial rule.
    const partial =
      terminationReason !== null &&
      terminationReason !== "ok" &&
      terminationReason !== "sitemap_unchanged";
    if (partial) {
      return (
        <Badge variant="warning" title={terminationReason}>
          {t("partial")}
        </Badge>
      );
    }
    return <Badge variant="success">{t("ok")}</Badge>;
  }
  if (status === "failed") return <Badge variant="destructive">{t("failed")}</Badge>;
  if (status === "cancelled") {
    return (
      <Badge variant="outline" className="text-muted-foreground">
        {t("cancelled")}
      </Badge>
    );
  }
  if (status === "running") return <Badge variant="soft">{t("running")}</Badge>;
  return (
    <Badge variant="outline" className="text-muted-foreground">
      {t("queued")}
    </Badge>
  );
}
