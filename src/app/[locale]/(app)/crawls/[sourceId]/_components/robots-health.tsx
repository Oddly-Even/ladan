import { getFormatter, getNow, getTranslations } from "next-intl/server";
import { AlertTriangle, Bot, CheckCircle2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import type { RobotsSnapshot } from "@/lib/crawler/robots";
import { RobotsSyncButton } from "./robots-sync-button";

type Props = {
  sourceId: string;
  robots: RobotsSnapshot | null;
  /** Per-source request delay (seconds), used to show the enforced gap. */
  configuredDelaySeconds: number | null;
  /** `skipped_by_robots` from the last terminal run; null when never run. */
  skippedByRobotsLastRun: number | null;
};

/**
 * robots.txt health surface for the Source detail page. Mirrors
 * `SitemapHealthCard`: renders the persisted `crawl_source.robots_state`
 * snapshot and explains how we act on it (Crawl-delay → enforced gap,
 * Disallow → skipped URLs). The "sync robots.txt" button re-fetches without
 * running a full crawl.
 */
export async function RobotsHealthCard({
  sourceId,
  robots,
  configuredDelaySeconds,
  skippedByRobotsLastRun,
}: Props) {
  const [t, format, now] = await Promise.all([
    getTranslations("Sources.detail.robots"),
    getFormatter(),
    getNow(),
  ]);

  const header = (
    <div className="flex items-center justify-between gap-2">
      <div className="text-foreground flex items-center gap-2 text-[13px] font-medium">
        <Bot className="text-muted-foreground size-4 shrink-0" aria-hidden />
        {t("title")}
      </div>
      <RobotsSyncButton sourceId={sourceId} />
    </div>
  );

  if (!robots) {
    return (
      <Card className="mb-6 grid gap-2 px-4 py-3">
        {header}
        <p className="text-muted-foreground text-[12px]">{t("never")}</p>
      </Card>
    );
  }

  const enforcedGap = Math.max(robots.crawlDelaySeconds ?? 0, configuredDelaySeconds ?? 0);
  const fetchedAgo = format.relativeTime(new Date(robots.fetchedAt), now);

  // Couldn't read robots.txt (network/HTTP error). We fail open — crawl runs
  // unrestricted — so flag it but don't style it as a hard error.
  if (robots.found && !robots.fetched) {
    return (
      <Card className="mb-6 grid gap-2 px-4 py-3">
        {header}
        <div className="flex items-start gap-2 text-[12px]">
          <AlertTriangle className="text-warning mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="grid gap-0.5">
            <span className="text-foreground">{t("unreadable")}</span>
            {robots.error ? (
              <span className="text-foreground/80 font-mono text-[11px] break-all">
                {robots.error}
              </span>
            ) : null}
            <span className="text-muted-foreground">{t("lastFetched", { when: fetchedAgo })}</span>
          </div>
        </div>
      </Card>
    );
  }

  if (!robots.found) {
    return (
      <Card className="mb-6 grid gap-2 px-4 py-3">
        {header}
        <div className="text-muted-foreground flex items-center gap-2 text-[12px]">
          <CheckCircle2 className="text-success size-4 shrink-0" aria-hidden />
          <span>{t("none")}</span>
          <span className="text-muted-foreground/60">·</span>
          <span>{t("lastFetched", { when: fetchedAgo })}</span>
        </div>
      </Card>
    );
  }

  return (
    <Card className="mb-6 grid gap-2 px-4 py-3">
      {header}
      <ul className="text-[12px] leading-relaxed">
        {!robots.seedAllowed ? (
          <li className="text-destructive flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>{t("seedDisallowed")}</span>
          </li>
        ) : null}
        <li className="text-muted-foreground">
          {robots.crawlDelaySeconds != null
            ? t("crawlDelay", { seconds: robots.crawlDelaySeconds })
            : t("noCrawlDelay")}
        </li>
        {enforcedGap > 0 ? (
          <li className="text-muted-foreground">{t("enforcedGap", { seconds: enforcedGap })}</li>
        ) : null}
        <li className="text-muted-foreground">
          {t("declaredSitemaps", { count: robots.declaredSitemaps.length })}
        </li>
        {skippedByRobotsLastRun != null && skippedByRobotsLastRun > 0 ? (
          <li className="text-muted-foreground">
            {t("skippedLastRun", { count: format.number(skippedByRobotsLastRun) })}
          </li>
        ) : null}
        <li className="text-muted-foreground/80">{t("lastFetched", { when: fetchedAgo })}</li>
      </ul>
    </Card>
  );
}
