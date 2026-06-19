"use client";

import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";

import { usePathname, useRouter } from "@/i18n/navigation";
import { SegmentedToggle } from "@/components/ui/segmented-toggle";
import type { HealthWindow } from "../../health/_components/health-charts";

/** Page-level 24h / 7d switch — drives the trend charts via the `window` param. */
export function WindowToggle({ value }: { value: HealthWindow }) {
  const t = useTranslations("Health.windowsShort");
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  function select(w: HealthWindow) {
    const next = new URLSearchParams(params);
    if (w === "24h") next.delete("window");
    else next.set("window", w);
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname);
  }

  return (
    <SegmentedToggle
      value={value}
      onValueChange={select}
      options={[
        { value: "24h", label: t("24h") },
        { value: "7d", label: t("7d") },
      ]}
    />
  );
}
