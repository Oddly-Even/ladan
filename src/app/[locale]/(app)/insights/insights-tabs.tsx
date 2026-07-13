"use client";

import { useTranslations } from "next-intl";

import { usePathname, useRouter } from "@/i18n/navigation";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

/**
 * Luckor/Frågelogg switch across the two real /insights routes (the
 * observability ViewTabs shape, but navigating — the query log keeps its own
 * URL so Morgonbriefen's `?q=` deep links and pagination survive). Rendered on
 * BOTH pages so the log is never a hidden corner button again.
 */
export function InsightsTabs() {
  const t = useTranslations("Insights.tabs");
  const router = useRouter();
  const pathname = usePathname();
  const value = pathname.startsWith("/insights/queries") ? "queries" : "gaps";

  function onValueChange(next: unknown) {
    if (next === value) return;
    router.push(next === "queries" ? "/insights/queries" : "/insights");
  }

  return (
    <Tabs value={value} onValueChange={onValueChange} className="mb-4">
      <TabsList>
        <TabsTrigger value="gaps">{t("gaps")}</TabsTrigger>
        <TabsTrigger value="queries">{t("queries")}</TabsTrigger>
      </TabsList>
    </Tabs>
  );
}
