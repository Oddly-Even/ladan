"use client";

import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { SourceHealthEntry } from "@/lib/health/source-overview-types";
import type { ServiceRef } from "@/lib/services/relations";
import { ServiceChips } from "@/app/[locale]/(app)/_components/service-refs";
import { KIND_ICON } from "./source-kind-icon";

/**
 * "Behöver åtgärd" — the failed/overdue sources, most-urgent first, each with a
 * one-line reason and a link into the flow where the operator fixes it (the
 * crawl log for web, the source's own page otherwise). We deliberately link to
 * existing surfaces rather than mint per-row retry mutations here.
 */
export function AttentionList({
  entries,
  total,
  servicesBySlug = {},
}: {
  entries: SourceHealthEntry[];
  total: number;
  /** Consuming services per collection slug — whose answers this failure degrades. */
  servicesBySlug?: Record<string, ServiceRef[]>;
}) {
  const t = useTranslations("Health.attention");
  const tKind = useTranslations("Health.kind");

  return (
    <section className="grid gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
        <span className="text-muted-foreground text-[11px]">
          {t("count", { shown: entries.length, total })}
        </span>
      </div>
      <div className="grid gap-2">
        {entries.map((e) => {
          const Icon = KIND_ICON[e.kind];
          const tone =
            e.status === "failed"
              ? { bar: "border-l-destructive", tile: "bg-destructive-muted text-destructive" }
              : { bar: "border-l-warning", tile: "bg-warning-muted text-warning" };
          const actionLabel = e.kind === "web" ? t("actions.viewLog") : t("actions.open");
          return (
            <Card
              key={`${e.kind}-${e.id}`}
              className={cn("flex flex-row items-center gap-4 border-l-2 px-4 py-3", tone.bar)}
            >
              <span
                className={cn(
                  "flex size-9 shrink-0 items-center justify-center rounded-lg",
                  tone.tile,
                )}
                aria-hidden
              >
                <Icon className="size-4" strokeWidth={1.75} />
              </span>
              <div className="grid min-w-0 flex-1 gap-0.5">
                <div className="flex items-center gap-2">
                  <span className="text-foreground truncate text-[13px] font-medium">
                    {e.title}
                  </span>
                  <span className="text-muted-foreground/80 border-border shrink-0 rounded border px-1.5 py-px text-[9.5px] font-medium tracking-wide uppercase">
                    {tKind(e.kind)}
                  </span>
                </div>
                <p className="text-muted-foreground truncate text-[12px]">{e.reason}</p>
                {(servicesBySlug[e.collectionSlug] ?? []).length > 0 ? (
                  <ServiceChips
                    services={servicesBySlug[e.collectionSlug]!}
                    anchor="knowledge"
                    max={3}
                    className="mt-0.5"
                  />
                ) : null}
              </div>
              {e.href ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  nativeButton={false}
                  render={<Link href={e.href} />}
                >
                  {actionLabel}
                </Button>
              ) : null}
            </Card>
          );
        })}
      </div>
    </section>
  );
}
