import { getFormatter, getTranslations } from "next-intl/server";
import { Card } from "@/components/ui/card";
import type { SourceStats } from "@/lib/sources/crawl-sources";

/**
 * "Why aren't all sitemap URLs indexed?" breakdown. Renders only for
 * sitemap-mode sources that have completed at least one run with the
 * disposition tally persisted (older runs predate the field — card stays
 * hidden until the next refresh).
 *
 * Categories collapse the long `NON_HTML_EXTENSIONS` list into operator-
 * meaningful buckets. PDF + DOCX are extractable when `index_linked_files`
 * is enabled; the card surfaces a hint when files are sitting on the table
 * but ingestion is off.
 */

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

export async function SitemapBreakdownCard({
  stats,
  indexLinkedFiles,
}: {
  stats: SourceStats;
  indexLinkedFiles: boolean;
}) {
  const d = stats.sitemapDisposition;
  if (!d) return null;

  const [t, format] = await Promise.all([
    getTranslations("Sources.detail.sitemapBreakdown"),
    getFormatter(),
  ]);

  const buckets: Record<Bucket, number> = { images: 0, pdfs: 0, docs: 0, av: 0, other: 0 };
  for (const [ext, count] of Object.entries(d.nonHtmlByExt)) {
    buckets[bucketFor(ext)] += count;
  }

  const extractablePending = !indexLinkedFiles && (buckets.pdfs > 0 || buckets.docs > 0);

  return (
    <Card className="mb-6 px-4 py-3">
      <div className="text-foreground mb-2 flex items-baseline gap-2 text-[13px] font-medium">
        <span>{t("title")}</span>
        <span className="text-muted-foreground text-[11px]">
          {t("total", { count: format.number(d.total) })}
        </span>
      </div>
      <ul className="text-foreground/90 grid max-w-md gap-1 text-[12px]">
        <Row label={t("indexed")} value={format.number(stats.totalPagesIndexed)} emphasis />
        {d.html !== stats.totalPagesIndexed && (
          <Row
            indent
            label={t("eligible")}
            value={format.number(d.html)}
            hint={t("eligibleHint")}
          />
        )}
        {(stats.lastRun?.skippedByContentType ?? 0) > 0 && (
          <Row
            indent
            label={t("skippedByContentType")}
            value={format.number(stats.lastRun!.skippedByContentType)}
            hint={t("skippedByContentTypeHint")}
          />
        )}
        {buckets.images > 0 && (
          <Row indent label={t("images")} value={format.number(buckets.images)} />
        )}
        {buckets.pdfs > 0 && (
          <Row
            indent
            label={t("pdfs")}
            value={format.number(buckets.pdfs)}
            hint={!indexLinkedFiles ? t("notIngested") : t("ingested")}
          />
        )}
        {buckets.docs > 0 && (
          <Row
            indent
            label={t("docs")}
            value={format.number(buckets.docs)}
            hint={!indexLinkedFiles ? t("notIngested") : t("ingested")}
          />
        )}
        {buckets.av > 0 && <Row indent label={t("audioVideo")} value={format.number(buckets.av)} />}
        {buckets.other > 0 && (
          <Row indent label={t("other")} value={format.number(buckets.other)} />
        )}
        {d.outOfScope > 0 && (
          <Row
            label={t("outOfScope")}
            value={format.number(d.outOfScope)}
            hint={t("outOfScopeHint")}
          />
        )}
      </ul>
      {extractablePending && (
        <p className="text-muted-foreground mt-2 text-[11px]">{t("enableFileIndexingHint")}</p>
      )}
    </Card>
  );
}

function Row({
  label,
  value,
  hint,
  indent,
  emphasis,
}: {
  label: string;
  value: string;
  hint?: string;
  indent?: boolean;
  emphasis?: boolean;
}) {
  return (
    <li
      className={
        "flex items-baseline justify-between gap-2 " +
        (indent ? "pl-3 " : "") +
        (emphasis ? "font-medium" : "")
      }
    >
      <span className="flex items-baseline gap-2">
        <span>{label}</span>
        {hint && <span className="text-muted-foreground text-[11px]">{hint}</span>}
      </span>
      <span className="font-mono tabular-nums">{value}</span>
    </li>
  );
}
