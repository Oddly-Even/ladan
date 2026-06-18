import { getFormatter, getNow, getTranslations } from "next-intl/server";
import { AlertTriangle, Bot, CheckCircle2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import type { RobotsSnapshot } from "@oddly-even/kravla";
import type { SourceStats } from "@/lib/sources/crawl-sources";
import { RobotsSyncButton } from "./robots-sync-button";

const IMAGE_EXTS = new Set([
  ".avif",
  ".bmp",
  ".gif",
  ".ico",
  ".jfif",
  ".jpeg",
  ".jpg",
  ".png",
  ".svg",
  ".tif",
  ".tiff",
  ".webp",
]);
const PDF_EXTS = new Set([".pdf"]);
const DOC_EXTS = new Set([
  ".doc",
  ".docx",
  ".odp",
  ".ods",
  ".odt",
  ".ppt",
  ".pptx",
  ".rtf",
  ".xls",
  ".xlsx",
]);
const AV_EXTS = new Set([
  ".aac",
  ".avi",
  ".flac",
  ".flv",
  ".mkv",
  ".mov",
  ".mp3",
  ".mp4",
  ".ogg",
  ".wav",
  ".webm",
  ".wma",
  ".wmv",
]);

type Bucket = "images" | "pdfs" | "docs" | "av" | "other";

function bucketFor(ext: string): Bucket {
  if (IMAGE_EXTS.has(ext)) return "images";
  if (PDF_EXTS.has(ext)) return "pdfs";
  if (DOC_EXTS.has(ext)) return "docs";
  if (AV_EXTS.has(ext)) return "av";
  return "other";
}

type Props = {
  sourceId: string;
  stats: SourceStats;
  indexLinkedFiles: boolean;
  indexLinkedDatasets: boolean;
  robots: RobotsSnapshot | null;
  configuredDelaySeconds: number | null;
  skippedByRobotsLastRun: number | null;
  /** `datasets_skipped` from the last terminal run — tabular links found but not opted in. */
  datasetsSkippedLastRun: number | null;
  showRobots: boolean;
};

/**
 * Whether `CrawlDiagnosticsCard` would render anything. The detail page calls
 * this to decide if the "show details" collapsible below the tech tiles is
 * worth showing — robots now lives in its own tile, so this checks only the
 * sitemap-disposition / health / datasets-skipped sections (i.e. with
 * `showRobots` off).
 */
export function hasCrawlDiagnostics(
  stats: SourceStats,
  opts: { indexLinkedDatasets: boolean; datasetsSkippedLastRun: number | null },
): boolean {
  const showSitemapHealth = Boolean(
    stats.sitemapHealth?.lastError || stats.sitemapHealth?.lastSuccessAt,
  );
  const showBreakdown = Boolean(stats.sitemapDisposition);
  const showDatasetsSkipped = !opts.indexLinkedDatasets && (opts.datasetsSkippedLastRun ?? 0) > 0;
  return showSitemapHealth || showBreakdown || showDatasetsSkipped;
}

export async function CrawlDiagnosticsCard({
  sourceId,
  stats,
  indexLinkedFiles,
  indexLinkedDatasets,
  robots,
  configuredDelaySeconds,
  skippedByRobotsLastRun,
  datasetsSkippedLastRun,
  showRobots,
}: Props) {
  const [tSitemapHealth, tBreakdown, tRobots, format, now] = await Promise.all([
    getTranslations("Sources.detail.sitemapHealth"),
    getTranslations("Sources.detail.sitemapBreakdown"),
    getTranslations("Sources.detail.robots"),
    getFormatter(),
    getNow(),
  ]);

  const health = stats.sitemapHealth;
  const showSitemapHealth = Boolean(health?.lastError || health?.lastSuccessAt);
  const d = stats.sitemapDisposition;
  const showBreakdown = Boolean(d);
  const showBody = showBreakdown || showRobots;
  const twoColumnBody = showBreakdown && showRobots;
  // Tabular links were found but vanish without the opt-in — tell the
  // operator the toggle exists instead of leaving a worker log line.
  const showDatasetsSkipped = !indexLinkedDatasets && (datasetsSkippedLastRun ?? 0) > 0;

  if (!showSitemapHealth && !showBreakdown && !showRobots && !showDatasetsSkipped) return null;

  const buckets: Record<Bucket, number> = { images: 0, pdfs: 0, docs: 0, av: 0, other: 0 };
  if (d) {
    for (const [ext, count] of Object.entries(d.nonHtmlByExt)) {
      buckets[bucketFor(ext)] += count;
    }
  }
  const excludedSitemapItems = d
    ? [
        { key: "images", label: tBreakdown("images"), value: buckets.images },
        { key: "pdfs", label: tBreakdown("pdfs"), value: buckets.pdfs },
        { key: "docs", label: tBreakdown("docs"), value: buckets.docs },
        { key: "audioVideo", label: tBreakdown("audioVideo"), value: buckets.av },
        { key: "other", label: tBreakdown("other"), value: buckets.other },
        {
          key: "outOfScope",
          label: tBreakdown("outOfScope"),
          value: d.outOfScope,
          hint: tBreakdown("outOfScopeHint"),
        },
      ].filter((item) => item.value > 0)
    : [];

  const extractablePending = Boolean(
    !indexLinkedFiles && d && (buckets.pdfs > 0 || buckets.docs > 0),
  );
  const enforcedGap = robots
    ? Math.max(robots.crawlDelaySeconds ?? 0, configuredDelaySeconds ?? 0)
    : 0;
  const fetchedAgo = robots ? format.relativeTime(new Date(robots.fetchedAt), now) : "";

  return (
    <Card className="mb-6 overflow-hidden px-4 py-0">
      {showDatasetsSkipped ? (
        <section className={showSitemapHealth || showBody ? "border-b py-3" : "py-3"}>
          <div className="flex items-start gap-3">
            <AlertTriangle className="text-warning mt-0.5 size-4 shrink-0" aria-hidden />
            <div className="grid gap-0.5 text-[13px]">
              <div className="text-foreground font-medium">
                {tBreakdown("datasetsSkippedTitle", {
                  count: format.number(datasetsSkippedLastRun!),
                })}
              </div>
              <div className="text-muted-foreground text-[12px]">
                {tBreakdown("datasetsSkippedHint")}
              </div>
            </div>
          </div>
        </section>
      ) : null}
      {showSitemapHealth ? (
        <section className={showBody ? "border-b py-3" : "py-3"}>
          {health!.lastError ? (
            <div className="flex items-start gap-3">
              <AlertTriangle className="text-destructive mt-0.5 size-4 shrink-0" aria-hidden />
              <div className="grid gap-1 text-[13px]">
                <div className="text-foreground font-medium">{tSitemapHealth("errorTitle")}</div>
                <div className="text-muted-foreground">
                  {tSitemapHealth("errorAt", {
                    location: health!.lastError.location,
                    when: format.relativeTime(new Date(health!.lastError.at), now),
                  })}
                </div>
                <div className="text-foreground/90 font-mono text-[12px] break-all">
                  {health!.lastError.message}
                </div>
              </div>
            </div>
          ) : (
            <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-[12px]">
              <CheckCircle2 className="text-success size-4 shrink-0" aria-hidden />
              <span>
                {tSitemapHealth("lastSuccess", {
                  when: format.relativeTime(new Date(health!.lastSuccessAt!), now),
                })}
              </span>
              <span className="text-muted-foreground/60">·</span>
              <span>{tSitemapHealth("subSitemaps", { count: health!.subSitemapCount })}</span>
              {stats.sitemapUrlCount != null ? (
                <>
                  <span className="text-muted-foreground/60">·</span>
                  <span>
                    {tSitemapHealth(d ? "urlCountFetchable" : "urlCount", {
                      count: format.number(d?.html ?? stats.sitemapUrlCount),
                    })}
                  </span>
                </>
              ) : null}
            </div>
          )}
        </section>
      ) : null}

      {showBody ? (
        <div
          className={
            twoColumnBody
              ? "grid divide-y md:grid-cols-[minmax(0,1fr)_minmax(320px,0.82fr)] md:divide-x md:divide-y-0"
              : "grid"
          }
        >
          {d ? (
            <section className={twoColumnBody ? "py-4 md:pr-5" : "py-4"}>
              <div className="text-foreground mb-2 flex items-baseline gap-2 text-[13px] font-medium">
                <span>{tBreakdown("title")}</span>
                <span className="text-muted-foreground text-[11px]">
                  {tBreakdown("fetchableTotal", { count: format.number(d.html) })}
                </span>
              </div>
              <ul className="text-foreground/90 grid max-w-xl gap-1 text-[12px]">
                <Row
                  label={tBreakdown("indexed")}
                  value={format.number(stats.totalPagesIndexed)}
                  emphasis
                />
                {d.html !== stats.totalPagesIndexed && (
                  <Row
                    indent
                    label={tBreakdown("eligible")}
                    value={format.number(d.html)}
                    hint={tBreakdown("eligibleHint")}
                  />
                )}
                {(stats.lastRun?.skippedByContentType ?? 0) > 0 && (
                  <Row
                    indent
                    label={tBreakdown("skippedByContentType")}
                    value={format.number(stats.lastRun!.skippedByContentType)}
                    hint={tBreakdown("skippedByContentTypeHint")}
                  />
                )}
                {excludedSitemapItems.length > 0 && (
                  <li className="mt-3 border-t pt-3">
                    <div className="text-muted-foreground mb-1 flex items-baseline justify-between gap-2 text-[11px]">
                      <span className="tracking-wide uppercase">
                        {tBreakdown("notFetchedTitle")}
                      </span>
                      <span className="font-mono tabular-nums">
                        {format.number(d.total - d.html)}
                      </span>
                    </div>
                    <ul className="text-muted-foreground grid gap-1">
                      {excludedSitemapItems.map((item) => (
                        <Row
                          key={item.key}
                          muted
                          label={item.label}
                          value={format.number(item.value)}
                          hint={item.hint ?? tBreakdown("notFetchedHint")}
                        />
                      ))}
                    </ul>
                  </li>
                )}
              </ul>
              {extractablePending ? (
                <p className="text-muted-foreground mt-2 text-[11px]">
                  {tBreakdown("enableFileIndexingHint")}
                </p>
              ) : null}
            </section>
          ) : null}

          {showRobots ? (
            <section className={twoColumnBody ? "py-4 md:pl-5" : "py-4"}>
              <div className="mb-3 flex items-center justify-between gap-3">
                <div className="text-foreground flex items-center gap-2 text-[13px] font-medium">
                  <Bot className="text-muted-foreground size-4 shrink-0" aria-hidden />
                  {tRobots("title")}
                </div>
                <RobotsSyncButton sourceId={sourceId} />
              </div>

              {!robots ? (
                <p className="text-muted-foreground text-[12px]">{tRobots("never")}</p>
              ) : robots.found && !robots.fetched ? (
                <div className="flex items-start gap-2 text-[12px]">
                  <AlertTriangle className="text-warning mt-0.5 size-4 shrink-0" aria-hidden />
                  <div className="grid gap-0.5">
                    <span className="text-foreground">{tRobots("unreadable")}</span>
                    {robots.error ? (
                      <span className="text-foreground/80 font-mono text-[11px] break-all">
                        {robots.error}
                      </span>
                    ) : null}
                    <span className="text-muted-foreground">
                      {tRobots("lastFetched", { when: fetchedAgo })}
                    </span>
                  </div>
                </div>
              ) : !robots.found ? (
                <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-[12px]">
                  <CheckCircle2 className="text-success size-4 shrink-0" aria-hidden />
                  <span>{tRobots("none")}</span>
                  <span className="text-muted-foreground/60">·</span>
                  <span>{tRobots("lastFetched", { when: fetchedAgo })}</span>
                </div>
              ) : (
                <ul className="grid gap-1 text-[12px] leading-relaxed">
                  {!robots.seedAllowed ? (
                    <li className="text-destructive flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                      <span>{tRobots("seedDisallowed")}</span>
                    </li>
                  ) : null}
                  <li className="text-muted-foreground">
                    {robots.crawlDelaySeconds != null
                      ? tRobots("crawlDelay", { seconds: robots.crawlDelaySeconds })
                      : tRobots("noCrawlDelay")}
                  </li>
                  {enforcedGap > 0 ? (
                    <li className="text-muted-foreground">
                      {tRobots("enforcedGap", { seconds: enforcedGap })}
                    </li>
                  ) : null}
                  <li className="text-muted-foreground">
                    {tRobots("declaredSitemaps", { count: robots.declaredSitemaps.length })}
                  </li>
                  {skippedByRobotsLastRun != null && skippedByRobotsLastRun > 0 ? (
                    <li className="text-muted-foreground">
                      {tRobots("skippedLastRun", { count: format.number(skippedByRobotsLastRun) })}
                    </li>
                  ) : null}
                  <li className="text-muted-foreground/80">
                    {tRobots("lastFetched", { when: fetchedAgo })}
                  </li>
                </ul>
              )}
            </section>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

function Row({
  label,
  value,
  hint,
  indent,
  emphasis,
  muted,
}: {
  label: string;
  value: string;
  hint?: string;
  indent?: boolean;
  emphasis?: boolean;
  muted?: boolean;
}) {
  return (
    <li
      className={
        "flex items-baseline justify-between gap-2 " +
        (indent ? "pl-3 " : "") +
        (emphasis ? "font-medium " : "") +
        (muted ? "text-muted-foreground" : "")
      }
    >
      <span className="flex items-baseline gap-2">
        <span>{label}</span>
        {hint ? <span className="text-muted-foreground text-[11px]">{hint}</span> : null}
      </span>
      <span className="font-mono tabular-nums">{value}</span>
    </li>
  );
}
