"use client";

import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { toast } from "sonner";
import { MoreHorizontal, Pause, Play, RefreshCw, Square, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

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
  cancelRunAction,
  deleteSourceStandaloneAction,
  pauseSourceAction,
  resumeSourceAction,
  triggerRunAction,
} from "@/app/actions/sources";

export function SourceRowActions({
  sourceId,
  sourceUrl,
  paused,
  runningRunId,
  linkedCollections,
}: {
  sourceId: string;
  sourceUrl: string;
  paused: boolean;
  /** Id of the in-flight (queued/running) run, or null when none is active. */
  runningRunId: string | null;
  linkedCollections: { slug: string; name: string }[];
}) {
  const t = useTranslations("Sources.index");
  const tDetail = useTranslations("Sources.detail");
  const router = useRouter();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const actionCollection = linkedCollections[0] ?? null;

  async function trigger(force: boolean) {
    if (!actionCollection) {
      toast.error(tDetail("noCollectionForRun"));
      return;
    }
    try {
      await triggerRunAction(actionCollection.slug, sourceId, { force });
      toast.success(force ? tDetail("toastForceQueued") : tDetail("toastRunQueued"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tDetail("toastRunFailed"));
    }
  }

  async function cancel() {
    if (!runningRunId) return;
    try {
      await cancelRunAction(runningRunId);
      toast.success(tDetail("toastRunCancelled"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tDetail("toastCancelFailed"));
    }
  }

  async function togglePaused() {
    try {
      if (paused) {
        await resumeSourceAction(sourceId);
        toast.success(tDetail("toastResumed"));
      } else {
        await pauseSourceAction(sourceId);
        toast.success(tDetail("toastPaused"));
      }
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }

  async function onConfirmDelete() {
    setDeleting(true);
    try {
      const result = await deleteSourceStandaloneAction(sourceId);
      switch (result.kind) {
        case "deleted":
          toast.success(t("deleteDialog.toastDeleted"));
          break;
        case "still-linked":
          toast.error(
            t("deleteDialog.toastStillLinked", { count: result.linkedCollectionIds.length }),
          );
          break;
        case "not-found":
          toast.error(t("deleteDialog.toastNotFound"));
          break;
      }
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("deleteDialog.toastFailed"));
    } finally {
      setDeleting(false);
      setConfirmOpen(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button size="icon-sm" variant="ghost" aria-label={t("actionsAriaLabel")}>
              <MoreHorizontal />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem disabled={paused || !actionCollection} onClick={() => trigger(false)}>
            <Play />
            {tDetail("runNow")}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={paused || !actionCollection} onClick={() => trigger(true)}>
            <RefreshCw />
            {tDetail("runForce")}
          </DropdownMenuItem>
          {runningRunId ? (
            <DropdownMenuItem onClick={cancel}>
              <Square />
              {tDetail("cancelRun")}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onClick={togglePaused}>
            {paused ? <Play /> : <Pause />}
            {paused ? tDetail("resumeSource") : tDetail("pauseSource")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmOpen(true)}>
            <Trash2 />
            {t("delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        contentClassName="sm:max-w-sm"
        title={t("deleteDialog.title")}
        description={
          linkedCollections.length > 0
            ? t("deleteDialog.bodyLinked", { url: sourceUrl, count: linkedCollections.length })
            : t("deleteDialog.bodyOrphan", { url: sourceUrl })
        }
        destructive
        pending={deleting}
        confirmLabel={deleting ? t("deleteDialog.deleting") : t("deleteDialog.confirm")}
        onConfirm={onConfirmDelete}
      >
        {linkedCollections.length > 0 ? (
          <ul className="text-destructive list-disc pl-5 text-sm">
            {linkedCollections.map((c) => (
              <li key={c.name}>{c.name}</li>
            ))}
          </ul>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
