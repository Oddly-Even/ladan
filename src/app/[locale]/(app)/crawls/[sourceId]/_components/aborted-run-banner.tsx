import { getFormatter, getTranslations } from "next-intl/server";
import { AlertTriangle } from "lucide-react";

import { cn } from "@/lib/utils";
import type { CrawlRunRow } from "@/lib/providers/types";
import { AbortedRunActions } from "./aborted-run-actions";
import type { UrlFilter } from "./trigger-run-button";

/**
 * Prominent banner for a last terminal run that did not finish cleanly. The
 * header subtitle only carries a small status pill; this explains *why* the run
 * stopped and offers retry + log actions. Reason-aware: a `cancelled` run on a
 * crawl-delayed site gets the specific "raise the rate limit or split the
 * source" guidance, everything else gets a concise message.
 *
 * Renders nothing for a healthy run (`completed` + `ok`/`sitemap_unchanged`) or
 * when there is no terminal run yet.
 */
export async function AbortedRunBanner({
  run,
  collectionSlug,
  sourceId,
  crawlDelaySeconds,
  requestDelaySeconds,
}: {
  run: CrawlRunRow | null;
  collectionSlug: string | null;
  sourceId: string;
  /** From the source's robots.txt snapshot (`robotsState.crawlDelaySeconds`). */
  crawlDelaySeconds: number | null;
  /** Operator-configured per-request delay. */
  requestDelaySeconds: number | null;
}) {
  if (!run) return null;
  const reason = run.terminationReason;
  const healthy =
    run.status === "completed" && (reason === "ok" || reason === "sitemap_unchanged" || !reason);
  if (healthy) return null;
  // Only terminal runs warrant a banner — an in-flight run has its own progress UI.
  if (run.status === "queued" || run.status === "running") return null;

  const [t, format] = await Promise.all([
    getTranslations("Sources.detail.abortedRun"),
    getFormatter(),
  ]);

  const done = format.number(run.pagesCount);
  const total = run.pagesToCrawl != null ? format.number(run.pagesToCrawl) : null;
  const incomplete = run.pagesToCrawl != null && run.pagesCount < run.pagesToCrawl;
  const effectiveDelay = Math.max(crawlDelaySeconds ?? 0, requestDelaySeconds ?? 0);
  const durationMs =
    run.startedAt && run.finishedAt
      ? new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime()
      : null;

  let variant: "danger" | "warning" = "danger";
  let title: string;
  let body: React.ReactNode;
  let logFilter: UrlFilter = "indexed";

  if (run.status === "failed") {
    title = t("failedTitle");
    body = run.error ? (
      <span className="text-foreground/90 font-mono text-[12px] break-all">{run.error}</span>
    ) : (
      t("failedHint")
    );
    logFilter = "errors";
  } else if (reason === "robots_blocked_seed") {
    title = t("robotsBlockedTitle");
    body = t("robotsBlockedHint");
  } else if (reason === "partial") {
    variant = "warning";
    title = total ? t("partialTitle", { done, total }) : t("partialTitleNoTotal", { done });
    body = t("partialHint");
    logFilter = "errors";
  } else {
    // `cancelled` — the watchdog/time-limit abort, or an operator stop.
    title = total ? t("cancelledTitle", { done, total }) : t("cancelledTitleNoTotal", { done });
    body =
      effectiveDelay > 0 && incomplete && durationMs != null
        ? t.rich("crawlDelayDiagnosis", {
            duration: humanizeDuration(durationMs),
            seconds: effectiveDelay,
            code: (chunks) => (
              <code className="bg-card text-foreground/90 rounded px-1 py-0.5 font-mono text-[12px]">
                {chunks}
              </code>
            ),
          })
        : t("cancelledHint");
  }

  // Custom layout (not the shared <Callout>): the mockup places the action
  // buttons to the right of the title row, but Callout stacks title-over-body
  // full width. We reuse Callout's exact token classes to stay on-system.
  const tone =
    variant === "danger"
      ? { box: "border-destructive/30 bg-destructive-muted", head: "text-destructive" }
      : { box: "border-warning/30 bg-warning-muted", head: "text-warning" };

  return (
    <div className={cn("mb-6 rounded-xl border px-[18px] py-[15px]", tone.box)}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className={cn("flex items-center gap-2 text-[13.5px] font-semibold", tone.head)}>
            <AlertTriangle className="size-4 shrink-0" aria-hidden />
            {title}
          </div>
          <div className="text-fg-2 mt-1.5 ml-6 text-[13px] leading-[1.5]">{body}</div>
        </div>
        <AbortedRunActions
          collectionSlug={collectionSlug}
          sourceId={sourceId}
          runId={run.id}
          logFilter={logFilter}
        />
      </div>
    </div>
  );
}

/** Compact "2 d 13 h" / "5 h 12 min" / "8 min" run duration. */
function humanizeDuration(ms: number): string {
  const totalMin = Math.max(Math.floor(ms / 60_000), 0);
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  return `${m} min`;
}
