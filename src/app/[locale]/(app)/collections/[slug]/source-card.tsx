"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowUpRight, MoreHorizontal, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { listRunsAction, triggerRunAction, unlinkSourceAction } from "@/app/actions/sources";
import type { CrawlRunRow, CrawlSourceRow } from "@/lib/providers/types";
import { RunStatusPill } from "@/app/[locale]/(app)/_components/run-status-pill";
import { EditSourceDialog } from "./edit-source-dialog";

type SourcePublic = Omit<CrawlSourceRow, "httpAuthPassEncrypted">;

export function SourceCard({
  source,
  collectionSlug,
}: {
  source: SourcePublic;
  collectionSlug: string;
}) {
  const t = useTranslations("Collections.sources.card");
  const tCommon = useTranslations("Common");
  const format = useFormatter();
  const router = useRouter();
  const [runs, setRuns] = useState<CrawlRunRow[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [, startTransition] = useTransition();

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function tick() {
      const next = await listRunsAction(source.id);
      if (cancelled) return;
      setRuns(next);
      const hasActive = next.some((r) => r.status === "queued" || r.status === "running");
      timer = setTimeout(tick, hasActive ? 3_000 : 15_000);
    }
    tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [source.id]);

  function onTrigger(opts: { force?: boolean } = {}) {
    startTransition(async () => {
      try {
        await triggerRunAction(collectionSlug, source.id, opts);
        toast.success(opts.force ? t("toastForceQueued") : t("toastRunQueued"));
        const next = await listRunsAction(source.id);
        setRuns(next);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastRunFailed"));
      }
    });
  }

  async function onConfirmDelete() {
    setDeleting(true);
    try {
      const result = await unlinkSourceAction(collectionSlug, source.id);
      switch (result.kind) {
        case "unlinked":
          toast.success(t("toastUnlinked", { count: result.remainingLinkCount }));
          break;
        case "unlinked-and-deleted":
          toast.success(t("toastUnlinkedAndDeleted"));
          break;
        case "not-linked":
          toast.message(t("toastNotLinked"));
          break;
      }
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastRemoveFailed"));
    } finally {
      setDeleting(false);
      setConfirmingDelete(false);
    }
  }

  const detailHref = `/sources/${source.id}?from=${encodeURIComponent(collectionSlug)}`;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          <Link
            href={detailHref}
            className="group/url hover:text-brand inline-flex items-center gap-1 transition-colors"
          >
            <span className="truncate">{source.url}</span>
            <ArrowUpRight
              aria-hidden
              strokeWidth={1.75}
              className="text-muted-foreground size-3.5 opacity-0 transition-opacity duration-150 group-hover/url:opacity-100"
            />
          </Link>
        </CardTitle>
        <CardDescription className="flex flex-wrap items-center gap-2 text-xs">
          <Badge variant="outline">{source.crawlType}</Badge>
          <Badge variant="outline">{t("depthBadge", { depth: source.depth })}</Badge>
          {source.httpAuthUser ? (
            <Badge variant="outline">{t("basicAuthBadge", { user: source.httpAuthUser })}</Badge>
          ) : null}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-xs">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">{t("recentRunsLabel")}</span>
          <div className="flex items-center gap-1">
            <Button size="sm" variant="outline" onClick={() => onTrigger()}>
              {t("runNow")}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button size="icon-sm" variant="ghost" aria-label={t("actionsAriaLabel")}>
                    <MoreHorizontal />
                  </Button>
                }
              />
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => onTrigger({ force: true })}>
                  <RefreshCw />
                  {t("forceRecrawl")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setEditing(true)}>
                  <Pencil />
                  {t("edit")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
                  <Trash2 />
                  {t("remove")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        {runs === null ? (
          <div className="text-muted-foreground">{t("loadingRuns")}</div>
        ) : runs.length === 0 ? (
          <div className="text-muted-foreground">{t("noRuns")}</div>
        ) : (
          <ul className="grid gap-1">
            {runs.slice(0, 5).map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2">
                  <RunStatusPill status={r.status} terminationReason={r.terminationReason} />
                  <span className="text-muted-foreground font-mono">
                    {t("pages", { count: r.pagesCount })}
                  </span>
                </span>
                <span className="text-muted-foreground font-mono">
                  {format.dateTime(new Date(r.finishedAt ?? r.createdAt), {
                    dateStyle: "short",
                    timeStyle: "short",
                  })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <EditSourceDialog
        collectionSlug={collectionSlug}
        source={source}
        open={editing}
        onOpenChange={setEditing}
      />

      <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("removeDialog.title")}</DialogTitle>
            <DialogDescription>
              {t.rich("removeDialog.body", {
                slug: collectionSlug,
                code: (chunks) => <code>{chunks}</code>,
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmingDelete(false)} disabled={deleting}>
              {tCommon("cancel")}
            </Button>
            <Button variant="destructive" onClick={onConfirmDelete} disabled={deleting}>
              {deleting ? t("removeDialog.removing") : t("removeDialog.remove")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
