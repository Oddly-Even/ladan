"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { MoreHorizontal, Pause, Play, RefreshCw, Trash2 } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import {
  deleteDatasetSourceAction,
  setDatasetSourcePausedAction,
  triggerDatasetPullAction,
} from "@/app/actions/sources";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type DatasetSourceCardData = {
  id: string;
  name: string;
  paused: boolean;
  nextRefreshAt: string | null;
};

/** One dataset source on the collection page: cadence state + pull/pause/delete. */
export function DatasetSourceCard({
  source,
  collectionSlug,
}: {
  source: DatasetSourceCardData;
  collectionSlug: string;
}) {
  const t = useTranslations("Collections.detail.datasetSource");
  const format = useFormatter();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  async function run(fn: () => Promise<unknown>, successMessage: string) {
    setBusy(true);
    try {
      await fn();
      toast.success(successMessage);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="grid gap-2 px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium">{source.name}</div>
          <div className="text-muted-foreground truncate font-mono text-[11px]">
            {source.paused
              ? t("paused")
              : source.nextRefreshAt
                ? t("nextPull", {
                    at: format.dateTime(new Date(source.nextRefreshAt), {
                      day: "numeric",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    }),
                  })
                : t("pullPending")}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="soft">{t("badge")}</Badge>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t("actionsAria")}
                  disabled={busy}
                >
                  <MoreHorizontal />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onClick={() =>
                  run(() => triggerDatasetPullAction(source.id, collectionSlug), t("toastPulled"))
                }
              >
                <RefreshCw /> {t("pullNow")}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() =>
                  run(
                    () => setDatasetSourcePausedAction(source.id, !source.paused, collectionSlug),
                    source.paused ? t("toastResumed") : t("toastPaused"),
                  )
                }
              >
                {source.paused ? <Play /> : <Pause />}
                {source.paused ? t("resume") : t("pause")}
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
                <Trash2 /> {t("delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <ConfirmDialog
        open={confirmingDelete}
        onOpenChange={setConfirmingDelete}
        title={t("deleteDialog.title")}
        description={t("deleteDialog.body", { name: source.name })}
        confirmLabel={t("delete")}
        cancelLabel={t("deleteDialog.cancel")}
        destructive
        onConfirm={() =>
          run(() => deleteDatasetSourceAction(source.id, collectionSlug), t("toastDeleted"))
        }
      />
    </Card>
  );
}
