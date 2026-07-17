"use client";

import { useState } from "react";
import { MoreHorizontal, Pause, Play, RefreshCw, Square, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  bulkDeleteSourceRowsAction,
  cancelRunAction,
  pauseSourceAction,
  resumeSourceAction,
  retryFailedPushDocumentsAction,
  setDatasetSourcePausedAction,
  setPushSourcePausedAction,
  triggerDatasetPullAction,
  triggerRunAction,
} from "@/app/actions/sources";
import type { ServiceRef } from "@/lib/services/relations";
import { AffectedServicesWarning } from "@/app/[locale]/(app)/_components/service-refs";

export type SourceOverviewActionRow = {
  id: string;
  kind: "web" | "push" | "dataset" | "curated";
  name: string;
  collectionSlug: string;
  crawlSourceId: string | null;
  paused: boolean;
  /** In-flight crawl run id (web rows), null when idle. */
  runId: string | null;
  failedDocumentCount: number;
  /** Services whose knowledge this source feeds — shown before pause/delete. */
  services: ServiceRef[];
};

/**
 * Kind-matched overflow menu for the consolidated /sources rows — the same
 * operations the spoke pages offer, without leaving the overview. Deletion
 * rides the bulk action (already kind-dispatching + audited) with one row.
 */
export function SourceOverviewRowActions({ row }: { row: SourceOverviewActionRow }) {
  const t = useTranslations("Sources.overview");
  const tMenu = useTranslations("Sources.overview.rowActionsMenu");
  const router = useRouter();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmPauseOpen, setConfirmPauseOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function run(fn: () => Promise<unknown>, successMessage: string) {
    try {
      await fn();
      toast.success(successMessage);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tMenu("toastFailed"));
    }
  }

  const performTogglePaused = () => {
    const next = !row.paused;
    const done = next ? tMenu("toastPaused") : tMenu("toastResumed");
    switch (row.kind) {
      case "web":
        return run(
          () =>
            next ? pauseSourceAction(row.crawlSourceId!) : resumeSourceAction(row.crawlSourceId!),
          done,
        );
      case "dataset":
        return run(() => setDatasetSourcePausedAction(row.id, next, row.collectionSlug), done);
      case "push":
        return run(() => setPushSourcePausedAction(row.id, next), done);
      case "curated":
        return undefined;
    }
  };

  const togglePaused = () => {
    if (!row.paused && row.services.length > 0) {
      setConfirmPauseOpen(true);
      return;
    }
    return performTogglePaused();
  };

  async function retryFailed() {
    try {
      const { requeued } = await retryFailedPushDocumentsAction(row.id);
      toast.success(tMenu("toastRetried", { count: requeued }));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tMenu("toastFailed"));
    }
  }

  async function onConfirmDelete() {
    setDeleting(true);
    try {
      const result = await bulkDeleteSourceRowsAction([
        { id: row.id, kind: row.kind, crawlSourceId: row.crawlSourceId },
      ]);
      const failure = result.failed[0];
      if (failure) toast.error(failure.error || tMenu("toastFailed"));
      else toast.success(tMenu("toastDeleted"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tMenu("toastFailed"));
    } finally {
      setDeleting(false);
      setConfirmOpen(false);
    }
  }

  const canPause = row.kind !== "curated";

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button size="icon-sm" variant="ghost" aria-label={t("rowActions")}>
              <MoreHorizontal />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          {row.kind === "web" ? (
            <>
              <DropdownMenuItem
                disabled={row.paused}
                onClick={() =>
                  run(
                    () => triggerRunAction(row.collectionSlug, row.crawlSourceId!),
                    tMenu("toastRunQueued"),
                  )
                }
              >
                <Play />
                {tMenu("runNow")}
              </DropdownMenuItem>
              {row.runId ? (
                <DropdownMenuItem
                  onClick={() => run(() => cancelRunAction(row.runId!), tMenu("toastCancelled"))}
                >
                  <Square />
                  {tMenu("cancelRun")}
                </DropdownMenuItem>
              ) : null}
            </>
          ) : null}
          {row.kind === "dataset" ? (
            <DropdownMenuItem
              disabled={row.paused}
              onClick={() =>
                run(
                  () => triggerDatasetPullAction(row.id, row.collectionSlug),
                  tMenu("toastPullQueued"),
                )
              }
            >
              <Play />
              {tMenu("pullNow")}
            </DropdownMenuItem>
          ) : null}
          {row.kind === "push" ? (
            <DropdownMenuItem disabled={row.failedDocumentCount === 0} onClick={retryFailed}>
              <RefreshCw />
              {tMenu("retryFailed")}
            </DropdownMenuItem>
          ) : null}
          {canPause ? (
            <DropdownMenuItem onClick={togglePaused}>
              {row.paused ? <Play /> : <Pause />}
              {row.paused ? tMenu("resume") : tMenu("pause")}
            </DropdownMenuItem>
          ) : null}
          {canPause ? <DropdownMenuSeparator /> : null}
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmOpen(true)}>
            <Trash2 />
            {tMenu("delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        contentClassName="sm:max-w-sm"
        title={tMenu("deleteTitle")}
        descriptionClassName="grid gap-2"
        description={
          <>
            <span>{tMenu("deleteBody", { name: row.name })}</span>
            <AffectedServicesWarning
              services={row.services}
              anchor="knowledge"
              description={tMenu("deleteAffectsServices")}
            />
          </>
        }
        destructive
        pending={deleting}
        confirmLabel={deleting ? tMenu("deleting") : tMenu("deleteConfirm")}
        onConfirm={onConfirmDelete}
      />
      <ConfirmDialog
        open={confirmPauseOpen}
        onOpenChange={setConfirmPauseOpen}
        contentClassName="sm:max-w-sm"
        title={tMenu("pauseTitle")}
        descriptionClassName="grid gap-2"
        description={
          <>
            <span>{tMenu("pauseBody", { name: row.name })}</span>
            <AffectedServicesWarning services={row.services} anchor="knowledge" />
          </>
        }
        pending={false}
        confirmLabel={tMenu("pauseConfirm")}
        onConfirm={() => {
          void performTogglePaused();
          setConfirmPauseOpen(false);
        }}
      />
    </>
  );
}
