"use client";

import { useTranslations } from "next-intl";

import { usePathname, useRouter } from "@/i18n/navigation";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

/** Logs/traces switch, synced to `?view=`. Filters are per-view, so switching resets them. */
export function ViewTabs({ view }: { view: "logs" | "traces" }) {
  const t = useTranslations("Observability.tabs");
  const router = useRouter();
  const pathname = usePathname();

  function onValueChange(value: unknown) {
    router.replace(value === "traces" ? `${pathname}?view=traces` : pathname);
  }

  return (
    <Tabs value={view} onValueChange={onValueChange}>
      <TabsList>
        <TabsTrigger value="logs">{t("logs")}</TabsTrigger>
        <TabsTrigger value="traces">{t("traces")}</TabsTrigger>
      </TabsList>
    </Tabs>
  );
}
