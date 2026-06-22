"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import { Clock, Library } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { MarkdownMark } from "./markdown-mark";

export type CuratedSourceCard = {
  id: string;
  name: string;
  collectionName: string;
  documentCount: number;
  /** Source creation time — the catalog card's recency stamp. */
  createdAt: string;
  /** OKF document-type tallies, busiest first. */
  types: { type: string; count: number }[];
};

/**
 * The curated-source catalog: a gallery of knowledge spaces, each card
 * surfacing the collection it lives in, its document count + OKF type
 * breakdown, and when it was created. Search + the kunskapsyta facet live in
 * the page's shared ListFilterControls toolbar; `sources` arrives already
 * filtered. (The "Ny kurerad källa" create flow lives in the page header.)
 */
export function CuratedSourcesList({ sources }: { sources: CuratedSourceCard[] }) {
  const t = useTranslations("Sources.curated");
  const format = useFormatter();
  const now = useNow();

  if (sources.length === 0) {
    return (
      <p className="text-muted-foreground rounded-lg border border-dashed px-4 py-10 text-center text-sm">
        {t("searchEmpty")}
      </p>
    );
  }

  return (
    <div className="grid gap-2.5">
      {sources.map((s) => (
        <Card key={s.id} interactive className="p-0">
          <Link href={`/sources/curated/${s.id}`} className="flex items-start gap-3.5 px-4 py-3.5">
            <span className="bg-brand-muted text-brand-strong mt-0.5 grid size-[34px] shrink-0 place-items-center rounded-lg">
              <MarkdownMark className="w-[22px]" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="text-foreground truncate text-sm font-semibold">{s.name}</span>
                  <span className="text-muted-foreground inline-flex min-w-0 items-center gap-1 text-[13px]">
                    <Library className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
                    <span className="truncate">{s.collectionName}</span>
                  </span>
                </div>
                <span
                  className="text-muted-foreground inline-flex shrink-0 items-center gap-1 text-[12px] tabular-nums"
                  title={t("lastUpdated", {
                    time: format.dateTime(new Date(s.createdAt), {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }),
                  })}
                >
                  <Clock className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
                  {format.relativeTime(new Date(s.createdAt), now)}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                <span className="text-muted-foreground text-[13px] tabular-nums">
                  {t("docCount", { count: s.documentCount })}
                </span>
                {/* Hide the type breakdown when it carries no extra info: a single
                    bucket that's the default "document" fallback just restates the
                    total count above (see curatedTypeCountsBySource). */}
                {(s.types.length > 1 || s.types[0]?.type !== "document") &&
                  s.types.map((ty) => (
                    <span
                      key={ty.type}
                      className="border-border-soft bg-surface-2 text-muted-foreground inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px]"
                    >
                      {ty.type}
                      <b className="text-foreground tabular-nums">{ty.count}</b>
                    </span>
                  ))}
              </div>
            </div>
          </Link>
        </Card>
      ))}
    </div>
  );
}
