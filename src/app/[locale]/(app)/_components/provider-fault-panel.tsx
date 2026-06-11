import { getFormatter, getNow, getTranslations } from "next-intl/server";
import { AlertTriangle, ArrowRight } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { ProviderFaultBanner } from "@/lib/providers/provider-faults";

/**
 * Dashboard warning when an embedding provider keeps failing (>= 3
 * consecutive classified faults). Detection only — the swap stays a human
 * decision on /providers. With a standby configured the per-call rescue is
 * already keeping retrieval alive; without one this is the prompt to add
 * one.
 */
export async function ProviderFaultPanel({ banners }: { banners: ProviderFaultBanner[] }) {
  if (banners.length === 0) return null;
  const [t, format, now] = await Promise.all([
    getTranslations("Dashboard.providerFaults"),
    getFormatter(),
    getNow(),
  ]);

  return (
    <Card className={cn("grid gap-2 px-5 py-4", "ring-warning/30 bg-warning-muted/30")}>
      <div className="flex items-center gap-2">
        <AlertTriangle className="text-warning size-5 shrink-0" strokeWidth={1.75} />
        <span className="text-foreground text-[14px] font-medium">{t("title")}</span>
        <Link
          href="/providers"
          className="text-muted-foreground hover:text-foreground ml-auto inline-flex items-center gap-1 text-[12px] transition-colors"
        >
          {t("action")}
          <ArrowRight className="size-3.5" strokeWidth={1.75} />
        </Link>
      </div>
      <div className="grid gap-1.5">
        {banners.map((b) => (
          <div key={b.embeddingModelId} className="grid gap-0.5 text-[12px]">
            <span className="text-foreground">
              {t("line", {
                model: b.modelName,
                count: b.count,
                last: format.relativeTime(new Date(b.lastAt), now),
              })}
            </span>
            <span className="text-muted-foreground">
              {b.hasStandby ? t("rescued") : t("noStandby")}
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
}
