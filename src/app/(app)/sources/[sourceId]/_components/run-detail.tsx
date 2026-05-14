"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { listRunPagesAction } from "@/app/actions/sources";
import type {
  CrawlRunPageRow,
  CrawlRunPageStatus,
} from "@/lib/sources/crawl-runs";

/**
 * Per-URL outcome list for one run. Loaded on demand (the run-history row
 * is collapsed by default — only fetches when expanded). Defaults to hiding
 * `unchanged` rows since on stable sites those are the bulk of entries and
 * read as noise; a toggle reveals them.
 */
export function RunDetail({ runId }: { runId: string }) {
  const [rows, setRows] = useState<CrawlRunPageRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showUnchanged, setShowUnchanged] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const result = await listRunPagesAction(runId);
        if (cancelled) return;
        setRows(result);
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : "Failed to load run detail";
        setError(message);
        toast.error(message);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [runId]);

  if (error) {
    return (
      <div className="px-4 py-3 text-[12px] text-destructive">{error}</div>
    );
  }

  if (rows === null) {
    return (
      <div className="grid gap-2 px-4 py-3">
        <Skeleton className="h-4 w-72" />
        <Skeleton className="h-4 w-96" />
        <Skeleton className="h-4 w-64" />
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="px-4 py-4 text-center text-[12px] text-muted-foreground">
        No per-URL events recorded. This run pre-dates per-URL tracking, or no URLs
        were attempted.
      </div>
    );
  }

  const unchangedCount = rows.filter((r) => r.status === "unchanged").length;
  const visible = showUnchanged ? rows : rows.filter((r) => r.status !== "unchanged");

  return (
    <div className="grid gap-2 border-t border-border-subtle px-4 py-3">
      {unchangedCount > 0 ? (
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-muted-foreground">
            {visible.length} of {rows.length} shown
          </span>
          <button
            type="button"
            onClick={() => setShowUnchanged((v) => !v)}
            className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            {showUnchanged
              ? `Hide unchanged (${unchangedCount})`
              : `Show unchanged (${unchangedCount})`}
          </button>
        </div>
      ) : null}

      <ul className="grid gap-1">
        {visible.map((r) => (
          <li
            key={r.url}
            className="grid grid-cols-[110px_1fr_auto] items-center gap-3 rounded-md px-2 py-1 text-[12px] hover:bg-surface-2"
          >
            <StatusBadge status={r.status} />
            <a
              href={r.url}
              target="_blank"
              rel="noopener noreferrer"
              className="truncate font-mono text-foreground transition-colors hover:text-brand"
              title={r.url}
            >
              {r.url}
            </a>
            <span className="font-mono text-[11px] text-muted-foreground">
              {r.httpStatus !== null && r.httpStatus !== undefined
                ? r.httpStatus
                : r.errorMessage
                  ? truncate(r.errorMessage, 60)
                  : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function StatusBadge({ status }: { status: CrawlRunPageStatus }) {
  const v = variantFor(status);
  return (
    <Badge
      variant={v.variant}
      className={cn("justify-self-start font-mono text-[10px]", v.className)}
    >
      {labelFor(status)}
    </Badge>
  );
}

function variantFor(status: CrawlRunPageStatus): {
  variant: "soft" | "success" | "warning" | "destructive" | "outline";
  className?: string;
} {
  switch (status) {
    case "indexed":
      return { variant: "success" };
    case "unchanged":
      return { variant: "outline", className: "text-muted-foreground" };
    case "http_error":
    case "fetch_error":
    case "indexing_error":
      return { variant: "destructive" };
    case "timeout":
      return { variant: "warning" };
  }
}

function labelFor(status: CrawlRunPageStatus): string {
  switch (status) {
    case "indexing_error":
      return "index error";
    case "http_error":
      return "http error";
    case "fetch_error":
      return "fetch error";
    default:
      return status;
  }
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}
