"use client";

import { useEffect, useState, useTransition } from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { X } from "lucide-react";
import { toast } from "sonner";

import { Link } from "@/i18n/navigation";
import { formatDuration } from "@/lib/format";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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

  return (
    <Card className="overflow-hidden p-0">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
              {t("columns.status")}
            </TableHead>
            <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
              {t("columns.source")}
            </TableHead>
            <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
              {t("columns.queuedAt")}
            </TableHead>
            <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
              {t("columns.elapsed")}
            </TableHead>
            <TableHead className="w-10 pr-4" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            const elapsed = r.startedAt ? now.getTime() - new Date(r.startedAt).getTime() : null;
            return (
              <TableRow key={r.runId}>
                <TableCell className="px-4 py-2">
                  <RunStatusPill status={r.status} terminationReason={null} />
                </TableCell>
                <TableCell className="py-2 font-mono text-[12px]">
                  <Link
                    href={`/sources/${r.crawlSourceId}`}
                    className="text-foreground hover:text-brand truncate underline-offset-4 hover:underline"
                  >
                    {r.sourceUrl}
                  </Link>
                </TableCell>
                <TableCell className="text-muted-foreground py-2 text-[12px]">
                  {format.relativeTime(new Date(r.createdAt), now)}
                </TableCell>
                <TableCell className="text-foreground py-2 text-right font-mono text-[12px]">
                  {formatDuration(elapsed)}
                </TableCell>
                <TableCell className="py-2 pr-4">
                  <button
                    className="text-muted-foreground hover:text-destructive rounded p-1 transition-colors"
                    disabled={pending}
                    title={tSources("cancelRun")}
                    onClick={() => {
                      startTransition(async () => {
                        try {
                          await cancelRunAction(r.runId);
                          toast.success(tSources("toastRunCancelled"));
                        } catch (err) {
                          toast.error(
                            err instanceof Error ? err.message : tSources("toastCancelFailed"),
                          );
                        }
                      });
                    }}
                  >
                    <X className="size-3.5" />
                  </button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </Card>
  );
}
