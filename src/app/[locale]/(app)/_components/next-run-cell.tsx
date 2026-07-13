"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";

import type { NextRunInfo } from "@/lib/health/source-overview-types";

/**
 * "Nästa körning" label for a source — shared by the Källhälsa table and the
 * consolidated /sources list so the schedule reads identically everywhere.
 * Renders an em dash for kinds without a schedule signal (manual uploads).
 */
export function NextRunCell({ nextRun }: { nextRun: NextRunInfo | null }) {
  const t = useTranslations("Health.nextRun");
  const format = useFormatter();
  const now = useNow();
  if (!nextRun) return <>—</>;
  switch (nextRun.kind) {
    case "running":
      return <>{t("running")}</>;
    case "paused":
      return <>{t("paused")}</>;
    case "manual":
      return <>{t("manual")}</>;
    case "continuous":
      return <>{t("continuous")}</>;
    case "scheduled":
      return <>{format.relativeTime(new Date(nextRun.at), now)}</>;
  }
}
