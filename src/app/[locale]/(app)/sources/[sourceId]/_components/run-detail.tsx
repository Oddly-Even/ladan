"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { listRunPagesAction } from "@/app/actions/sources";
import type { CrawlRunPageRow, CrawlRunPageStatus } from "@/lib/sources/crawl-runs";

/**
 * Per-URL outcome list for one run. Loaded on demand (the run-history row
 * is collapsed by default — only fetches when expanded). Defaults to hiding
 * `unchanged` rows since on stable sites those are the bulk of entries and
 * read as noise; a toggle reveals them.
 */
export function RunDetail({ runId }: { runId: string }) {
  const t = useTranslations("Sources.runDetail");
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
        const message = err instanceof Error ? err.message : t("loadFailed");
        setError(message);
        toast.error(message);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [runId, t]);

  if (error) {
    return <div className="text-destructive px-4 py-3 text-[12px]">{error}</div>;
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
      <div className="text-muted-foreground px-4 py-4 text-center text-[12px]">
        {t("emptyNoEvents")}
      </div>
    );
  }

  const unchangedCount = rows.filter((r) => r.status === "unchanged").length;
  const visible = showUnchanged ? rows : rows.filter((r) => r.status !== "unchanged");

  return (
    <div className="border-border-subtle grid gap-2 border-t px-4 py-3">
      {unchangedCount > 0 ? (
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-muted-foreground">
            {t("shownOfTotal", { visible: visible.length, total: rows.length })}
          </span>
          <button
            type="button"
            onClick={() => setShowUnchanged((v) => !v)}
            className="text-muted-foreground hover:text-foreground underline-offset-4 hover:underline"
          >
            {showUnchanged
              ? t("hideUnchanged", { count: unchangedCount })
              : t("showUnchanged", { count: unchangedCount })}
          </button>
        </div>
      ) : null}

      <ul className="grid gap-1">
        {visible.map((r) => (
          <li
            key={r.url}
            className="hover:bg-surface-2 grid grid-cols-[110px_1fr_auto] items-center gap-3 rounded-md px-2 py-1 text-[12px]"
          >
            <StatusBadge status={r.status} />
            <a
              href={r.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground hover:text-brand truncate font-mono transition-colors"
              title={r.url}
            >
              {r.url}
            </a>
            <span className="text-muted-foreground font-mono text-[11px]">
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
  const t = useTranslations("Sources.runDetail.status");
  const v = variantFor(status);
  return (
    <Badge
      variant={v.variant}
      className={cn("justify-self-start font-mono text-[10px]", v.className)}
    >
      {labelFor(status, t)}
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

function labelFor(status: CrawlRunPageStatus, t: (key: string) => string): string {
  switch (status) {
    case "indexed":
      return t("indexed");
    case "unchanged":
      return t("unchanged");
    case "indexing_error":
      return t("indexError");
    case "http_error":
      return t("httpError");
    case "fetch_error":
      return t("fetchError");
    case "timeout":
      return t("timeout");
  }
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}
