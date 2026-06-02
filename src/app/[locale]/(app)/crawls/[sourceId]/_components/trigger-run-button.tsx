"use client";

import { useEffect, useState, useTransition } from "react";
import { Link, useRouter } from "@/i18n/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { ChevronDown, ExternalLink, FileText, Loader2, Play, Square, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ButtonGroup, ButtonGroupSeparator } from "@/components/ui/button-group";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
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
import { cn } from "@/lib/utils";
import {
  cancelRunAction,
  getPageContentAction,
  listRunPagesAction,
  listRunsWithCountsAction,
  pauseSourceAction,
  resumeSourceAction,
  triggerRunAction,
} from "@/app/actions/sources";
import { formatCost } from "@/lib/format";
import type { CrawlRunRow } from "@/lib/providers/types";
import type { CrawlRunPageRow, RunCost, RunPageCounts } from "@/lib/sources/crawl-runs";

type RunWithCounts = CrawlRunRow & { counts: RunPageCounts | null; cost: RunCost | null };

function formatDuration(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return `${min}m ${sec}s`;
  const hr = Math.floor(min / 60);
  const remainMin = min % 60;
  return `${hr}h ${remainMin}m`;
}

function RunDuration({ run }: { run: CrawlRunRow }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (run.status !== "running" || !run.startedAt) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [run.status, run.startedAt]);

  if (!run.startedAt) return <span className="text-muted-foreground">—</span>;

  if (run.status === "running") {
    const elapsed = now - new Date(run.startedAt).getTime();
    return <span>{formatDuration(elapsed)}</span>;
  }

  if (run.finishedAt) {
    const duration = new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime();
    return <span>{formatDuration(duration)}</span>;
  }

  return <span className="text-muted-foreground">—</span>;
}

type UrlFilter = "indexed" | "unchanged" | "errors" | "new" | "skipped";

function CountCell({
  value,
  runId,
  filter,
  className,
  onShowUrls,
}: {
  value: number;
  runId: string;
  filter: UrlFilter;
  className?: string;
  onShowUrls: (runId: string, filter: UrlFilter) => void;
}) {
  if (value === 0) {
    return <span className="text-muted-foreground">0</span>;
  }
  return (
    <button
      className={`hover:underline ${className ?? ""}`}
      onClick={() => onShowUrls(runId, filter)}
    >
      {value}
    </button>
  );
}

function RunUrlsDialog({
  open,
  onOpenChange,
  pages,
  filter,
  loading,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pages: CrawlRunPageRow[];
  filter: UrlFilter;
  loading: boolean;
}) {
  const tStatus = useTranslations("Sources.indexedPages.status");
  const tDialog = useTranslations("Sources.detail.runDialog");
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
  const [content, setContent] = useState<string | null>(null);
  const [contentLoading, startContentTransition] = useTransition();

  const filtered = pages.filter((p) => {
    if (filter === "new") return p.isNewPage;
    if (filter === "indexed") return p.status === "indexed" && !p.isNewPage;
    if (filter === "unchanged") return p.status === "unchanged";
    if (filter === "skipped")
      return p.status === "skipped_robots" || p.status === "skipped_unavailable";
    return ["http_error", "timeout", "fetch_error", "indexing_error"].includes(p.status);
  });

  function selectPage(pageRow: CrawlRunPageRow) {
    if (pageRow.url === selectedUrl) return;
    setSelectedUrl(pageRow.url);
    setContent(null);
    if (pageRow.sourceDocumentId) {
      startContentTransition(async () => {
        const next = await getPageContentAction(pageRow.sourceDocumentId!);
        setContent(next?.rawText ?? null);
      });
    }
  }

  function handleOpenChange(next: boolean) {
    if (!next) {
      setSelectedUrl(null);
      setContent(null);
    }
    onOpenChange(next);
  }

  const selectedPage = filtered.find((p) => p.url === selectedUrl);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex h-[70vh] flex-col overflow-hidden sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="text-sm">
            {tDialog(filter, { count: filtered.length })}
          </DialogTitle>
        </DialogHeader>
        {loading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="text-muted-foreground size-5 animate-spin" />
          </div>
        ) : filtered.length === 0 ? (
          <p className="text-muted-foreground py-8 text-center text-[13px]">{tDialog("noUrls")}</p>
        ) : (
          <div className="flex min-h-0 flex-1 gap-3 overflow-hidden">
            <div className="w-72 shrink-0 overflow-y-auto rounded-md border">
              {filtered.map((p) => (
                <button
                  key={p.url}
                  type="button"
                  onClick={() => selectPage(p)}
                  className={cn(
                    "flex w-full min-w-0 items-start gap-2 border-b px-3 py-2 text-left transition-colors last:border-b-0",
                    selectedUrl === p.url ? "bg-surface-2" : "hover:bg-surface-2/50",
                  )}
                >
                  <FileText className="text-muted-foreground mt-0.5 size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 text-[12px] leading-snug">
                    <span className="block truncate font-mono">{urlPath(p.url)}</span>
                    {filter === "errors" ? (
                      <span className="text-destructive block text-[11px]">
                        {tStatus(
                          p.status as "http_error" | "timeout" | "fetch_error" | "indexing_error",
                        )}
                        {p.httpStatus ? ` (${p.httpStatus})` : ""}
                      </span>
                    ) : null}
                  </span>
                </button>
              ))}
            </div>

            <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-md border">
              {selectedPage ? (
                <>
                  <div className="border-b px-4 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate font-mono text-[12px]">
                        {selectedPage.url}
                      </span>
                      <a
                        href={selectedPage.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-muted-foreground hover:text-foreground ml-auto shrink-0 transition-colors"
                      >
                        <ExternalLink className="size-3.5" />
                      </a>
                    </div>
                  </div>
                  <div className="bg-muted/20 flex-1 overflow-y-auto p-4">
                    {!selectedPage.sourceDocumentId ? (
                      <p className="text-muted-foreground text-sm italic">
                        {selectedPage.errorMessage ?? "No content"}
                      </p>
                    ) : contentLoading ? (
                      <div className="text-muted-foreground flex items-center gap-2 text-sm">
                        <Loader2 className="size-4 animate-spin" />
                      </div>
                    ) : content ? (
                      <pre className="text-[12px] leading-relaxed whitespace-pre-wrap">
                        {content}
                      </pre>
                    ) : (
                      <p className="text-muted-foreground text-sm italic">{tDialog("noContent")}</p>
                    )}
                  </div>
                </>
              ) : (
                <div className="text-muted-foreground flex flex-1 items-center justify-center text-sm">
                  {tDialog("selectPage")}
                </div>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function urlPath(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return url;
  }
}

export function SourceRunActions({
  collectionSlug,
  sourceId,
  paused,
  activeRunId,
}: {
  collectionSlug: string | null;
  sourceId: string;
  paused: boolean;
  activeRunId: string | null;
}) {
  const t = useTranslations("Sources.detail");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [isPaused, setIsPaused] = useState(paused);
  const [currentActiveRunId, setCurrentActiveRunId] = useState(activeRunId);
  const runDisabled = pending || !collectionSlug;

  function trigger(force: boolean) {
    if (!collectionSlug) {
      toast.error(t("noCollectionForRun"));
      return;
    }
    if (isPaused) {
      toast.error(t("pausedCannotRun"));
      return;
    }
    startTransition(async () => {
      try {
        const run = await triggerRunAction(collectionSlug, sourceId, { force });
        setCurrentActiveRunId(run.id);
        toast.success(force ? t("toastForceQueued") : t("toastRunQueued"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastRunFailed"));
      }
    });
  }

  function handleCancel(runId: string) {
    startTransition(async () => {
      try {
        await cancelRunAction(runId);
        setCurrentActiveRunId(null);
        toast.success(t("toastRunCancelled"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastCancelFailed"));
      }
    });
  }

  function handlePause() {
    startTransition(async () => {
      try {
        await pauseSourceAction(sourceId);
        setIsPaused(true);
        toast.success(t("toastPaused"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    });
  }

  function handleResume() {
    startTransition(async () => {
      try {
        await resumeSourceAction(sourceId);
        setIsPaused(false);
        toast.success(t("toastResumed"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    });
  }

  if (currentActiveRunId) {
    return (
      <div className="flex items-center gap-2">
        <Loader2 className="text-muted-foreground size-3.5 animate-spin" aria-hidden />
        <Button
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={() => handleCancel(currentActiveRunId)}
        >
          <Square className="size-3" />
          {t("cancelRun")}
        </Button>
      </div>
    );
  }

  if (isPaused) {
    return (
      <Button variant="default" size="sm" disabled={pending} onClick={handleResume}>
        <Play className="size-3" />
        {t("resumeSource")}
      </Button>
    );
  }

  return (
    <ButtonGroup className="bg-primary [&:has(:focus-visible)]:ring-brand-ring overflow-hidden rounded-lg [&:has(:focus-visible)]:ring-[3px]">
      <Button
        variant="default"
        size="sm"
        className="border-0 focus-visible:border-transparent focus-visible:ring-0"
        disabled={runDisabled}
        onClick={() => trigger(false)}
        title={!collectionSlug ? t("noCollectionForRun") : undefined}
      >
        <Play className="size-3" />
        {t("runNow")}
      </Button>
      <ButtonGroupSeparator className="bg-primary-foreground/20" />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="default"
              size="icon-sm"
              className="border-0 focus-visible:border-transparent focus-visible:ring-0"
              disabled={pending}
            >
              <ChevronDown className="size-3.5" />
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-auto whitespace-nowrap">
          <DropdownMenuItem disabled={!collectionSlug} onClick={() => trigger(true)}>
            {t("runForce")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={handlePause}>{t("pauseSource")}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
}

export function TriggerRunSection({ sourceId }: { sourceId: string }) {
  const t = useTranslations("Sources.detail");
  const format = useFormatter();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [runs, setRuns] = useState<RunWithCounts[]>([]);

  const [urlDialogOpen, setUrlDialogOpen] = useState(false);
  const [urlDialogPages, setUrlDialogPages] = useState<CrawlRunPageRow[]>([]);
  const [urlDialogFilter, setUrlDialogFilter] = useState<UrlFilter>("indexed");
  const [urlDialogLoading, setUrlDialogLoading] = useState(false);

  useEffect(() => {
    let alive = true;
    let wasActive = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    async function poll() {
      try {
        const next = await listRunsWithCountsAction(sourceId);
        if (!alive) return;
        setRuns(next);
        const active = next.some((r) => r.status === "queued" || r.status === "running");
        if (active || (wasActive && !active)) router.refresh();
        wasActive = active;
        timer = setTimeout(poll, active ? 5_000 : 30_000);
      } catch {
        if (alive) timer = setTimeout(poll, 30_000);
      }
    }
    poll();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [sourceId, router]);

  function showUrls(runId: string, filter: UrlFilter) {
    setUrlDialogFilter(filter);
    setUrlDialogOpen(true);
    setUrlDialogLoading(true);
    listRunPagesAction(runId)
      .then((pages) => {
        setUrlDialogPages(pages);
        setUrlDialogLoading(false);
      })
      .catch(() => {
        setUrlDialogLoading(false);
      });
  }

  function handleCancel(runId: string) {
    startTransition(async () => {
      try {
        await cancelRunAction(runId);
        toast.success(t("toastRunCancelled"));
        const next = await listRunsWithCountsAction(sourceId);
        setRuns(next);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastCancelFailed"));
      }
    });
  }

  const recentRuns = runs.slice(0, 5);

  const colClass =
    "text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase";

  return (
    <section className="mb-6 grid gap-2">
      <div>
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("recentRuns")}</h2>
      </div>
      {recentRuns.length > 0 ? (
        <div className="border-border-subtle bg-card ring-foreground/5 overflow-hidden rounded-lg border ring-1">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                  {t("runCol.status")}
                </TableHead>
                <TableHead className={colClass}>{t("runCol.new")}</TableHead>
                <TableHead className={colClass}>{t("runCol.updated")}</TableHead>
                <TableHead className={colClass}>{t("runCol.unchanged")}</TableHead>
                <TableHead className={colClass}>{t("runCol.skipped")}</TableHead>
                <TableHead className={colClass}>{t("runCol.errors")}</TableHead>
                <TableHead className={colClass}>{t("runCol.files")}</TableHead>
                <TableHead className={colClass}>{t("runCol.cost")}</TableHead>
                <TableHead className={colClass}>{t("runCol.duration")}</TableHead>
                <TableHead className={`${colClass} pr-4`}>{t("runCol.date")}</TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {recentRuns.map((r) => {
                const c = r.counts;
                const newPages = c?.newPages ?? 0;
                const updated = c ? c.indexed - newPages : 0;
                const unchanged = c?.unchanged ?? 0;
                const skipped = (c?.skipped_robots ?? 0) + (c?.skipped_unavailable ?? 0);
                const errors = c ? c.http_error + c.timeout + c.fetch_error + c.indexing_error : 0;
                const files = r.filesEnqueued ?? 0;
                const isCancellable = r.status === "queued" || r.status === "running";
                return (
                  <TableRow key={r.id} className="hover:bg-surface-2">
                    <TableCell className="px-4 py-2">
                      <div className="flex items-center gap-2">
                        <RunStatusPill status={r.status} terminationReason={r.terminationReason} />
                        {r.status === "running" && r.pagesToCrawl ? (
                          <span className="text-muted-foreground font-mono text-[11px]">
                            {format.number(newPages + updated + unchanged + skipped + errors)}/
                            {format.number(r.pagesToCrawl)}
                          </span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="py-2 text-right font-mono text-[12px]">
                      <CountCell value={newPages} runId={r.id} filter="new" onShowUrls={showUrls} />
                    </TableCell>
                    <TableCell className="py-2 text-right font-mono text-[12px]">
                      <CountCell
                        value={updated}
                        runId={r.id}
                        filter="indexed"
                        onShowUrls={showUrls}
                      />
                    </TableCell>
                    <TableCell className="py-2 text-right font-mono text-[12px]">
                      <CountCell
                        value={unchanged}
                        runId={r.id}
                        filter="unchanged"
                        className="text-muted-foreground"
                        onShowUrls={showUrls}
                      />
                    </TableCell>
                    <TableCell className="py-2 text-right font-mono text-[12px]">
                      <CountCell
                        value={skipped}
                        runId={r.id}
                        filter="skipped"
                        className="text-muted-foreground"
                        onShowUrls={showUrls}
                      />
                    </TableCell>
                    <TableCell className="py-2 text-right font-mono text-[12px]">
                      <CountCell
                        value={errors}
                        runId={r.id}
                        filter="errors"
                        className={errors > 0 ? "text-destructive" : undefined}
                        onShowUrls={showUrls}
                      />
                    </TableCell>
                    <TableCell className="py-2 text-right font-mono text-[12px]">
                      {files > 0 ? (
                        <Link
                          href={`/crawls/${sourceId}?files=1`}
                          className="hover:text-brand transition-colors hover:underline"
                          title={t("runCol.viewFiles")}
                        >
                          {files}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">0</span>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground py-2 text-right font-mono text-[12px]">
                      {r.cost ? formatCost(r.cost.costTotal, r.cost.currency, format) : "—"}
                    </TableCell>
                    <TableCell className="text-muted-foreground py-2 text-right font-mono text-[12px]">
                      <RunDuration run={r} />
                    </TableCell>
                    <TableCell className="text-muted-foreground py-2 pr-4 text-right font-mono text-[11px]">
                      {format.dateTime(new Date(r.finishedAt ?? r.startedAt ?? r.createdAt), {
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </TableCell>
                    <TableCell className="py-2 pr-2">
                      {isCancellable ? (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="text-muted-foreground hover:text-destructive"
                          onClick={() => handleCancel(r.id)}
                          disabled={pending}
                          title={t("cancelRun")}
                        >
                          <X className="size-3.5" />
                        </Button>
                      ) : null}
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

      <RunUrlsDialog
        open={urlDialogOpen}
        onOpenChange={setUrlDialogOpen}
        pages={urlDialogPages}
        filter={urlDialogFilter}
        loading={urlDialogLoading}
      />
    </section>
  );
}
