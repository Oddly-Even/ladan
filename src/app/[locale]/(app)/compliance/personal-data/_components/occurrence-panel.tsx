import { ArrowRight, ExternalLink, MapPin } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import type { PiiSnippet } from "@/lib/pii/occurrences";

export type OccurrenceCardView = {
  id: string;
  title: string | null;
  /** `source_document.kind` (web_page / e_service / file / push / …). */
  docKind: string;
  collectionName: string;
  updatedAt: string;
  /** External source URL — opens the original; null falls back to the in-app surface. */
  externalUri: string | null;
  /** Best in-app surface (crawl source, push source, or collection). */
  detailHref: string;
  snippet: PiiSnippet | null;
  sectionLabel: string | null;
};

/**
 * One "value in its context" card: the source it came from, the matched value
 * highlighted in its surrounding text, and where in the document it sits.
 * Server component — presentational, shared by the register's expanded row and
 * the all-occurrences page.
 */
export async function OccurrenceCard({ row }: { row: OccurrenceCardView }) {
  const t = await getTranslations("Compliance");

  return (
    <div className="border-border-soft bg-card grid gap-2.5 rounded-lg border p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span
            className="text-foreground truncate text-[13px] font-medium"
            title={row.title ?? undefined}
          >
            {row.title ?? (
              <span className="text-muted-foreground italic">{t("documents.noTitle")}</span>
            )}
          </span>
          <Badge variant="secondary" className="text-[10px]">
            {t(`docKinds.${row.docKind}`)}
          </Badge>
        </div>
        {row.externalUri ? (
          <a
            href={row.externalUri}
            target="_blank"
            rel="noopener noreferrer"
            className="text-muted-foreground hover:text-brand inline-flex shrink-0 items-center gap-1 text-[12px] transition-colors"
          >
            {t("occurrences.open")}
            <ExternalLink className="size-3.5" aria-hidden />
          </a>
        ) : (
          <Link
            href={row.detailHref}
            className="text-muted-foreground hover:text-brand inline-flex shrink-0 items-center gap-1 text-[12px] transition-colors"
          >
            {t("occurrences.open")}
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        )}
      </div>

      {row.snippet ? (
        <p className="border-border-strong bg-surface-2 text-fg-2 overflow-hidden rounded-md border-l-2 px-3 py-2 font-mono text-[12px] leading-relaxed">
          <span className="text-muted-foreground">{row.snippet.before}</span>
          <mark className="bg-warning-muted text-warning rounded px-1 py-0.5 font-medium">
            {row.snippet.match}
          </mark>
          <span className="text-muted-foreground">{row.snippet.after}</span>
        </p>
      ) : null}

      <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
        <span>{row.collectionName}</span>
        <span aria-hidden>·</span>
        <span>{row.updatedAt}</span>
        {row.sectionLabel ? (
          <>
            <span className="text-border-strong" aria-hidden>
              ·
            </span>
            <span className="inline-flex items-center gap-1">
              <MapPin className="size-3" aria-hidden />
              {t("occurrences.section", { name: row.sectionLabel })}
            </span>
          </>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The expanded-row body under a flagged identifier: every place the value
 * appears, with a "show all" link when the corpus has more than the preview.
 */
export async function OccurrencePanel({
  rows,
  total,
  allOccurrencesHref,
}: {
  rows: OccurrenceCardView[];
  total: number;
  allOccurrencesHref: string;
}) {
  const t = await getTranslations("Compliance");

  return (
    <div className="border-border-subtle bg-surface-1 grid gap-2.5 border-t px-4 py-3.5">
      <span className="text-muted-foreground font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase">
        {t("occurrences.heading", { count: total })}
      </span>
      {rows.map((row) => (
        <OccurrenceCard key={row.id} row={row} />
      ))}
      {total > rows.length ? (
        <Link
          href={allOccurrencesHref}
          className="text-muted-foreground hover:text-brand inline-flex items-center gap-1 pt-0.5 text-[12px] transition-colors"
        >
          {t("occurrences.showAll", { count: total })}
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      ) : null}
    </div>
  );
}
