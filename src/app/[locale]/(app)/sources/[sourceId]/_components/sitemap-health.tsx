import { getFormatter, getNow, getTranslations } from "next-intl/server";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import type { SourceStats } from "@/lib/sources/crawl-sources";

/**
 * Sitemap-load health surface for the Source detail page. Renders one of:
 *
 *   - Error card (red) when the most recent load reported `lastError`.
 *     Used for the "no silent errors" guarantee — sitemap-mode sources
 *     whose sitemap suddenly 404s or breaks visibility loud-and-clear.
 *   - Success card (subtle) when a load has succeeded at least once.
 *     Shows when the sitemap was last fetched + sub-sitemap fan-out.
 *   - Nothing when no load has run yet (crawl-mode sources without a
 *     discovered sitemap, or first-crawl-pending sources).
 *
 * `stats.sitemapHealth` carries the snapshot from `crawl_source.sitemap_state`.
 * Surface live, not behind a click — sitemap drift is a frequent cause
 * of "why aren't new pages showing up" and we want operators to see it
 * on the first screen.
 */
export async function SitemapHealthCard({ stats }: { stats: SourceStats }) {
  const health = stats.sitemapHealth;
  if (!health) return null;
  if (!health.lastError && !health.lastSuccessAt) return null;

  const [t, format, now] = await Promise.all([
    getTranslations("Sources.detail.sitemapHealth"),
    getFormatter(),
    getNow(),
  ]);

  if (health.lastError) {
    return (
      <Card className="border-destructive/40 bg-destructive/5 mb-6 px-4 py-3">
        <div className="flex items-start gap-3">
          <AlertTriangle className="text-destructive mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="grid gap-1 text-[13px]">
            <div className="text-foreground font-medium">{t("errorTitle")}</div>
            <div className="text-muted-foreground">
              {t("errorAt", {
                location: health.lastError.location,
                when: format.relativeTime(new Date(health.lastError.at), now),
              })}
            </div>
            <div className="text-foreground/90 font-mono text-[12px] break-all">
              {health.lastError.message}
            </div>
          </div>
        </div>
      </Card>
    );
  }

  // Success path — last load was clean. Subtle styling; this is reassurance,
  // not a callout.
  return (
    <Card className="mb-6 px-4 py-3">
      <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-[12px]">
        <CheckCircle2 className="text-success size-4 shrink-0" aria-hidden />
        <span>
          {t("lastSuccess", {
            when: format.relativeTime(new Date(health.lastSuccessAt!), now),
          })}
        </span>
        <span className="text-muted-foreground/60">·</span>
        <span>{t("subSitemaps", { count: health.subSitemapCount })}</span>
        {stats.sitemapUrlCount != null ? (
          <>
            <span className="text-muted-foreground/60">·</span>
            <span>{t("urlCount", { count: format.number(stats.sitemapUrlCount) })}</span>
          </>
        ) : null}
      </div>
    </Card>
  );
}
