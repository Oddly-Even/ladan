"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { RunDetail } from "./run-detail";
import { RunStatusPill, type RunStatus } from "@/app/(app)/_components/run-status-pill";
import type {
  CrawlRunPageStatus,
  RunPageCounts,
} from "@/lib/sources/crawl-runs";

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
  const [expanded, setExpanded] = useState<string | null>(null);

  if (runs.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border-subtle px-4 py-8 text-center text-[12px] text-muted-foreground">
        No runs yet. Trigger one from the Collection page or wait for the next
        scheduled tick.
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
            className="overflow-hidden rounded-lg border border-border-subtle bg-card ring-1 ring-foreground/5"
          >
            <button
              type="button"
              onClick={() => setExpanded(isOpen ? null : r.id)}
              className="grid w-full grid-cols-[auto_auto_1fr_auto] items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2"
              aria-expanded={isOpen}
            >
              <ChevronRight
                aria-hidden
                strokeWidth={1.75}
                className={cn(
                  "size-4 text-muted-foreground transition-transform duration-150",
                  isOpen && "rotate-90",
                )}
              />
              <RunStatusPill status={r.status} terminationReason={r.terminationReason} />
              <div className="grid min-w-0 gap-0.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
                  {counts ? <CountsSummary counts={counts} /> : null}
                </div>
                {r.error ? (
                  <span className="truncate text-[11px] text-destructive">
                    {r.error}
                  </span>
                ) : null}
              </div>
              <span className="font-mono text-[11px] text-muted-foreground">
                {formatTimestamp(r.finishedAt ?? r.startedAt ?? r.createdAt)}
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
  const all: { key: CrawlRunPageStatus; label: string; n: number }[] = [
    { key: "indexed", label: "indexed", n: counts.indexed },
    { key: "unchanged", label: "unchanged", n: counts.unchanged },
    { key: "http_error", label: "http_error", n: counts.http_error },
    { key: "timeout", label: "timeout", n: counts.timeout },
    { key: "fetch_error", label: "fetch_error", n: counts.fetch_error },
    { key: "indexing_error", label: "index_error", n: counts.indexing_error },
  ];
  const parts = all.filter((p) => p.n > 0);

  if (parts.length === 0) {
    return <span className="text-[11px] text-muted-foreground">no per-URL data</span>;
  }

  return (
    <>
      {parts.map((p, i) => (
        <span key={p.key} className="font-mono text-muted-foreground">
          {i > 0 ? <span aria-hidden> · </span> : null}
          <span className="text-foreground">{p.n}</span> {p.label}
        </span>
      ))}
    </>
  );
}

function formatTimestamp(date: Date): string {
  return new Date(date).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}
