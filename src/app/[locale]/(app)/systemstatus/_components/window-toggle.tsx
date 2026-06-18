"use client";

import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";

import { usePathname, useRouter } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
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
    <div className="bg-muted inline-flex items-center gap-0.5 rounded-lg p-0.5">
      {(["24h", "7d"] as const).map((w) => (
        <button
          key={w}
          type="button"
          onClick={() => select(w)}
          className={cn(
            "rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors",
            value === w
              ? "bg-foreground text-background"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {t(w)}
        </button>
      ))}
    </div>
  );
}
