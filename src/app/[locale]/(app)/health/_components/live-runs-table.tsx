"use client";

import { useEffect, useState, useTransition } from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { X } from "lucide-react";
import { toast } from "sonner";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { formatDuration } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { RunStatusPill } from "@/app/[locale]/(app)/_components/run-status-pill";
import { cancelRunAction } from "@/app/actions/sources";

const POLL_INTERVAL_MS = 5_000;

type LiveRun = {
  runId: string;
  crawlSourceId: string;
  sourceUrl: string;
  status: "queued" | "running";
  startedAt: string | null;
  createdAt: string;
  elapsedMs: number | null;
};

export function LiveRunsTable({ initial }: { initial: LiveRun[] }) {
  const [rows, setRows] = useState<LiveRun[]>(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const t = useTranslations("Health.liveRuns");
  const tCommon = useTranslations("Common");
  const tSources = useTranslations("Sources.detail");
  const format = useFormatter();
  // Refresh the page's notion of "now" alongside polled rows so elapsed
  // ticks forward visually instead of going stale between fetches.
  const now = useNow({ updateInterval: 1000 });

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const res = await fetch("/api/health/live-runs", { cache: "no-store" });
        if (!res.ok) throw new Error(`${res.status}`);
        const payload = (await res.json()) as { items: LiveRun[] };
        if (alive) {
          setRows(payload.items);
          setError(null);
        }
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : "fetch failed");
      }
    };
    const id = setInterval(tick, POLL_INTERVAL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  if (rows.length === 0) {
    return (
      <Card className="px-4 py-8 text-center">
        <p className="text-muted-foreground text-[12px]">{t("empty")}</p>
        {error ? <p className="text-destructive mt-2 text-[11px]">{error}</p> : null}
      </Card>
    );
  }

  // Columns are rebuilt each render so `now` (1s tick) keeps elapsed live.
  const columns: ColumnDef<LiveRun>[] = [
    {
      id: "status",
      header: t("columns.status"),
      cell: ({ row }) => <RunStatusPill status={row.original.status} terminationReason={null} />,
      meta: { width: "w-28" },
    },
    {
      id: "source",
      header: t("columns.source"),
      cell: ({ row }) => (
        <Link
          href={`/crawls/${row.original.crawlSourceId}`}
          title={row.original.sourceUrl}
          className="text-foreground hover:text-brand font-mono text-[12px] underline-offset-4 hover:underline"
        >
          {row.original.sourceUrl}
        </Link>
      ),
      meta: { truncate: true },
    },
    {
      id: "queuedAt",
      header: t("columns.queuedAt"),
      cell: ({ row }) => (
        <span className="text-muted-foreground text-[12px]">
          {format.relativeTime(new Date(row.original.createdAt), now)}
        </span>
      ),
      meta: { width: "w-40" },
    },
    {
      id: "elapsed",
      header: t("columns.elapsed"),
      cell: ({ row }) => {
        const elapsed = row.original.startedAt
          ? now.getTime() - new Date(row.original.startedAt).getTime()
          : null;
        return (
          <span className="text-foreground font-mono text-[12px]">{formatDuration(elapsed)}</span>
        );
      },
      meta: { width: "w-36", align: "right" },
    },
    {
      id: "actions",
      header: () => <span className="sr-only">{tCommon("actions")}</span>,
      cell: ({ row }) => (
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground hover:text-destructive"
          disabled={pending}
          title={tSources("cancelRun")}
          onClick={() => {
            startTransition(async () => {
              try {
                await cancelRunAction(row.original.runId);
                toast.success(tSources("toastRunCancelled"));
              } catch (err) {
                toast.error(err instanceof Error ? err.message : tSources("toastCancelFailed"));
              }
            });
          }}
        >
          <X className="size-3.5" />
        </Button>
      ),
      meta: { width: "w-12", align: "right" },
    },
  ];

  return (
    <DataTable columns={columns} data={rows} getRowId={(r) => r.runId} aria-label={t("title")} />
  );
}
