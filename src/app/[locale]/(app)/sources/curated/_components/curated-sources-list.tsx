"use client";

import { useMemo, useState } from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { Clock, FileText, Layers, Search } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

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
 * The curated-source catalog: a searchable gallery of knowledge spaces, each
 * card surfacing the collection it lives in, its document count + OKF type
 * breakdown, and when it was created. (The "Ny kurerad källa" create flow lives
 * in the page header.)
 */
export function CuratedSourcesList({ sources }: { sources: CuratedSourceCard[] }) {
  const t = useTranslations("Sources.curated");
  const format = useFormatter();
  const now = useNow();
  const [query, setQuery] = useState("");

  const totalDocs = useMemo(() => sources.reduce((sum, s) => sum + s.documentCount, 0), [sources]);

  const normalized = query.trim().toLowerCase();
  const filtered = normalized
    ? sources.filter((s) => `${s.name} ${s.collectionName}`.toLowerCase().includes(normalized))
    : sources;

  return (
    <div className="grid gap-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-sm">
          <Search
            aria-hidden
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-[15px] -translate-y-1/2"
          />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("searchPlaceholder")}
            className="h-9 pl-9"
            aria-label={t("searchPlaceholder")}
          />
        </div>
        <span className="text-muted-foreground shrink-0 font-mono text-[12px] tabular-nums">
          {t("summary", { sources: sources.length, docs: totalDocs })}
        </span>
      </div>

      {filtered.length === 0 ? (
        <p className="text-muted-foreground rounded-lg border border-dashed px-4 py-10 text-center text-sm">
          {t("searchEmpty")}
        </p>
      ) : (
        <div className="grid gap-2.5">
          {filtered.map((s) => (
            <Card key={s.id} interactive className="p-0">
              <Link
                href={`/sources/curated/${s.id}`}
                className="flex items-start gap-3.5 px-4 py-3.5"
              >
                <span className="bg-brand-muted text-brand-strong mt-0.5 grid size-[34px] shrink-0 place-items-center rounded-lg">
                  <FileText className="size-[18px]" strokeWidth={1.75} aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-foreground truncate text-sm font-semibold">
                        {s.name}
                      </span>
                      <span className="text-muted-foreground inline-flex min-w-0 items-center gap-1 text-[13px]">
                        <Layers className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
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
                    {s.types.map((ty) => (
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
      )}
    </div>
  );
}
