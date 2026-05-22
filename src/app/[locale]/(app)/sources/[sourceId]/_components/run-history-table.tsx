"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { RunDetail } from "./run-detail";
import { RunStatusPill, type RunStatus } from "@/app/[locale]/(app)/_components/run-status-pill";
import type { CrawlRunPageStatus, RunPageCounts } from "@/lib/sources/crawl-runs";

export type RunRow = {
  id: string;
  status: RunStatus;
  pagesCount: number;
  startedAt: Date | null;
  finishedAt: Date | null;
  terminationReason: string | null;
  error: string | null;
  createdAt: Date;
};

/**
 * Run history: one row per run, click to expand inline and load per-URL
 * detail lazily via the action. Failed runs keep their `error` message
 * visible even when collapsed.
 */
export function RunHistoryTable({
  runs,
  countsByRunId,
}: {
  runs: RunRow[];
  countsByRunId: Record<string, RunPageCounts>;
}) {
  const t = useTranslations("Sources.runHistory");
  const format = useFormatter();
  const [expanded, setExpanded] = useState<string | null>(null);

  if (runs.length === 0) {
    return (
      <div className="border-border-subtle text-muted-foreground rounded-lg border border-dashed px-4 py-8 text-center text-[12px]">
        {t("empty")}
      </div>
    );
  }

  return (
    <ul className="grid gap-2">
      {runs.map((r) => {
        const isOpen = expanded === r.id;
        const counts = countsByRunId[r.id] ?? null;
        return (
          <li
            key={r.id}
            className="border-border-subtle bg-card ring-foreground/5 overflow-hidden rounded-lg border ring-1"
          >
            <button
              type="button"
              onClick={() => setExpanded(isOpen ? null : r.id)}
              className="hover:bg-surface-2 grid w-full grid-cols-[auto_auto_1fr_auto] items-center gap-3 px-4 py-3 text-left transition-colors"
              aria-expanded={isOpen}
            >
              <ChevronRight
                aria-hidden
                strokeWidth={1.75}
                className={cn(
                  "text-muted-foreground size-4 transition-transform duration-150",
                  isOpen && "rotate-90",
                )}
              />
              <RunStatusPill status={r.status} terminationReason={r.terminationReason} />
              <div className="grid min-w-0 gap-0.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
                  {counts ? <CountsSummary counts={counts} /> : null}
                </div>
                {r.error ? (
                  <span className="text-destructive truncate text-[11px]">{r.error}</span>
                ) : null}
              </div>
              <span className="text-muted-foreground font-mono text-[11px]">
                {format.dateTime(new Date(r.finishedAt ?? r.startedAt ?? r.createdAt), {
                  day: "numeric",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            </button>
            {isOpen ? <RunDetail runId={r.id} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

function CountsSummary({ counts }: { counts: RunPageCounts }) {
  const t = useTranslations("Sources.runHistory.counts");
  const all: { key: CrawlRunPageStatus; label: string; n: number }[] = [
    { key: "indexed", label: t("indexed"), n: counts.indexed },
    { key: "unchanged", label: t("unchanged"), n: counts.unchanged },
    { key: "http_error", label: t("http_error"), n: counts.http_error },
    { key: "timeout", label: t("timeout"), n: counts.timeout },
    { key: "fetch_error", label: t("fetch_error"), n: counts.fetch_error },
    { key: "indexing_error", label: t("indexing_error"), n: counts.indexing_error },
  ];
  const parts = all.filter((p) => p.n > 0);

  if (parts.length === 0) {
    return <span className="text-muted-foreground text-[11px]">{t("noData")}</span>;
  }

  return (
    <>
      {parts.map((p, i) => (
        <span key={p.key} className="text-muted-foreground font-mono">
          {i > 0 ? <span aria-hidden> · </span> : null}
          <span className="text-foreground">{p.n}</span> {p.label}
        </span>
      ))}
    </>
  );
}
