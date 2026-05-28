"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { MoreHorizontal, Pause, Play, RefreshCw, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Link, useRouter } from "@/i18n/navigation";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HealthBadge } from "@/components/health-badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TableCell, TableRow } from "@/components/ui/table";
import { RunStatusPill, type RunStatus } from "@/app/[locale]/(app)/_components/run-status-pill";
import {
  pauseSourceAction,
  resumeSourceAction,
  triggerRunAction,
  unlinkSourceAction,
} from "@/app/actions/sources";
import type { SourceHealth } from "@/lib/health/source-health";
import type { CrawlSourceRow } from "@/lib/providers/types";

type SourcePublic = Omit<CrawlSourceRow, "httpAuthPassEncrypted">;
type SourceRunStatus = { status: RunStatus; terminationReason: string | null } | null;

export function SourceRow({
  source,
  collectionSlug,
  health,
  statusRun,
  hasEmbeddings,
  lastFetchedAt,
}: {
  source: SourcePublic;
  collectionSlug: string;
  health: SourceHealth;
  statusRun: SourceRunStatus;
  hasEmbeddings: boolean;
  lastFetchedAt: string | null;
}) {
  const t = useTranslations("Collections.sources.card");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [, startTransition] = useTransition();

  function onTrigger(opts: { force?: boolean } = {}) {
    startTransition(async () => {
      try {
        await triggerRunAction(collectionSlug, source.id, opts);
        toast.success(opts.force ? t("toastForceQueued") : t("toastRunQueued"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastRunFailed"));
      }
    });
  }

  function onTogglePaused() {
    startTransition(async () => {
      try {
        if (source.paused) {
          await resumeSourceAction(source.id);
          toast.success(t("toastResumed"));
        } else {
          await pauseSourceAction(source.id);
          toast.success(t("toastPaused"));
        }
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastPauseToggleFailed"));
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

  const detailHref = `/crawls/${source.id}?from=${encodeURIComponent(collectionSlug)}`;

  return (
    <>
      <TableRow className="hover:bg-surface-2">
        <TableCell className="overflow-hidden px-4 py-2">
          <Link
            href={detailHref}
            className="hover:text-brand block truncate font-mono text-[12px] transition-colors"
          >
            {source.url}
          </Link>
        </TableCell>
        <TableCell className="py-2">
          {health.kind === "paused" ? (
            <HealthBadge kind={health.kind} reason={health.reason} />
          ) : statusRun ? (
            <RunStatusPill
              status={statusRun.status}
              terminationReason={statusRun.terminationReason}
            />
          ) : health.kind === "ok" ? (
            <span className="text-muted-foreground text-[12px]">{t("healthy")}</span>
          ) : (
            <HealthBadge kind={health.kind} reason={health.reason} />
          )}
        </TableCell>
        <TableCell className="py-2">
          {!hasEmbeddings ? (
            <Badge variant="warning" className="text-[10px]">
              {t("notEmbeddedYet")}
            </Badge>
          ) : (
            <Badge variant="success" className="text-[10px]">
              {t("embedded")}
            </Badge>
          )}
        </TableCell>
        <TableCell className="text-muted-foreground py-2 text-right font-mono text-[11px]">
          {lastFetchedAt ?? "—"}
        </TableCell>
        <TableCell className="py-2 pr-4">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button size="icon-sm" variant="ghost" aria-label={t("actionsAriaLabel")}>
                  <MoreHorizontal />
                </Button>
              }
            />
            <DropdownMenuContent align="end" className="w-auto whitespace-nowrap">
              <DropdownMenuItem disabled={source.paused} onClick={() => onTrigger()}>
                <Play />
                {t("runNow")}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={source.paused} onClick={() => onTrigger({ force: true })}>
                <RefreshCw />
                {t("forceRecrawl")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onTogglePaused}>
                {source.paused ? <Play /> : <Pause />}
                {source.paused ? t("resume") : t("pause")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
                <Trash2 />
                {t("remove")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </TableCell>
      </TableRow>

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
            <Button variant="ghost" onClick={() => setConfirmingDelete(false)}>
              {tCommon("cancel")}
            </Button>
            <Button variant="destructive" onClick={onConfirmDelete} disabled={deleting}>
              {deleting ? tCommon("loading") : tCommon("delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
