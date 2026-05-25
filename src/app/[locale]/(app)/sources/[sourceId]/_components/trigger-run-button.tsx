"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "@/i18n/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { ChevronDown, Loader2, Play } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ButtonGroup, ButtonGroupSeparator } from "@/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { RunStatusPill } from "@/app/[locale]/(app)/_components/run-status-pill";
import { listRunsWithCountsAction, triggerRunAction } from "@/app/actions/sources";
import type { CrawlRunRow } from "@/lib/providers/types";
import type { RunPageCounts } from "@/lib/sources/crawl-runs";

type RunWithCounts = CrawlRunRow & { counts: RunPageCounts | null };

export function TriggerRunSection({
  collectionSlug,
  sourceId,
}: {
  collectionSlug: string | null;
  sourceId: string;
}) {
  const t = useTranslations("Sources.detail");
  const format = useFormatter();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [runs, setRuns] = useState<RunWithCounts[]>([]);
  const disabled = pending || !collectionSlug;

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    async function poll() {
      try {
        const next = await listRunsWithCountsAction(sourceId);
        if (!alive) return;
        setRuns(next);
        const active = next.some((r) => r.status === "queued" || r.status === "running");
        timer = setTimeout(poll, active ? 3_000 : 30_000);
      } catch {
        if (alive) timer = setTimeout(poll, 30_000);
      }
    }
    poll();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [sourceId]);

  function trigger(force: boolean) {
    if (!collectionSlug) {
      toast.error(t("noCollectionForRun"));
      return;
    }
    startTransition(async () => {
      try {
        await triggerRunAction(collectionSlug, sourceId, { force });
        toast.success(force ? t("toastForceQueued") : t("toastRunQueued"));
        const next = await listRunsWithCountsAction(sourceId);
        setRuns(next);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastRunFailed"));
      }
    });
  }

  const isActive = runs.some((r) => r.status === "queued" || r.status === "running");
  const recentRuns = runs.slice(0, 5);

  return (
    <section className="mb-6 grid gap-2">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("recentRuns")}</h2>
        <div className="flex items-center gap-2">
          {isActive ? <Loader2 className="text-muted-foreground size-3.5 animate-spin" /> : null}
          <ButtonGroup>
            <Button variant="outline" size="sm" disabled={disabled} onClick={() => trigger(false)}>
              <Play className="size-3" />
              {t("runNow")}
            </Button>
            <ButtonGroupSeparator />
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button variant="outline" size="icon-sm" disabled={disabled}>
                    <ChevronDown className="size-3.5" />
                  </Button>
                }
              />
              <DropdownMenuContent align="end" className="w-auto whitespace-nowrap">
                <DropdownMenuItem onClick={() => trigger(true)}>{t("runForce")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </ButtonGroup>
        </div>
      </div>
      {recentRuns.length > 0 ? (
        <div className="border-border-subtle bg-card ring-foreground/5 overflow-hidden rounded-lg border ring-1">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                  {t("runCol.status")}
                </TableHead>
                <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
                  {t("runCol.updated")}
                </TableHead>
                <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
                  {t("runCol.unchanged")}
                </TableHead>
                <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
                  {t("runCol.errors")}
                </TableHead>
                <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
                  {t("runCol.total")}
                </TableHead>
                <TableHead className="text-muted-foreground pr-4 text-right text-[11px] font-normal tracking-wide uppercase">
                  {t("runCol.date")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {recentRuns.map((r) => {
                const c = r.counts;
                const updated = c ? c.indexed : r.pagesCount;
                const unchanged = c?.unchanged ?? 0;
                const errors = c ? c.http_error + c.timeout + c.fetch_error + c.indexing_error : 0;
                const total = c ? updated + unchanged + errors : r.pagesCount;
                return (
                  <TableRow key={r.id} className="hover:bg-surface-2">
                    <TableCell className="px-4 py-2">
                      <RunStatusPill status={r.status} terminationReason={r.terminationReason} />
                    </TableCell>
                    <TableCell className="py-2 text-right font-mono text-[12px]">
                      {updated}
                    </TableCell>
                    <TableCell className="text-muted-foreground py-2 text-right font-mono text-[12px]">
                      {unchanged}
                    </TableCell>
                    <TableCell className="py-2 text-right font-mono text-[12px]">
                      {errors > 0 ? (
                        <span className="text-destructive">{errors}</span>
                      ) : (
                        <span className="text-muted-foreground">0</span>
                      )}
                    </TableCell>
                    <TableCell className="py-2 text-right font-mono text-[12px]">{total}</TableCell>
                    <TableCell className="text-muted-foreground py-2 pr-4 text-right font-mono text-[11px]">
                      {format.dateTime(new Date(r.finishedAt ?? r.startedAt ?? r.createdAt), {
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : (
        <div className="border-border-subtle text-muted-foreground rounded-lg border border-dashed px-4 py-8 text-center text-[12px]">
          {t("noRuns")}
        </div>
      )}
    </section>
  );
}
