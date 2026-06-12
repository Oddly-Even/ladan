"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { CalendarClock, MoreHorizontal, Pause, Play, RefreshCw, Trash2 } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import {
  deleteDatasetSourceAction,
  setDatasetSourceCadenceAction,
  setDatasetSourcePausedAction,
  triggerDatasetPullAction,
} from "@/app/actions/sources";
import { DATASET_CADENCE_PRESETS, datasetCadenceKey } from "@/lib/data-sources/cadence";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type DatasetSourceCardData = {
  id: string;
  name: string;
  paused: boolean;
  nextRefreshAt: string | null;
  refreshIntervalMinutes: number | null;
};

/** Card chrome for the collection page; /open-data nests the bare row instead. */
export function DatasetSourceCard({
  source,
  collectionSlug,
}: {
  source: DatasetSourceCardData;
  collectionSlug: string;
}) {
  return (
    <Card className="grid gap-2 px-4 py-3">
      <DatasetSourceRow source={source} collectionSlug={collectionSlug} />
    </Card>
  );
}

/** One dataset source: cadence state + pull/pause/delete. */
export function DatasetSourceRow({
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

  const cadenceKey = datasetCadenceKey(source.refreshIntervalMinutes);
  const cadenceLabel =
    cadenceKey !== null
      ? t(`cadence.${cadenceKey}`)
      : source.refreshIntervalMinutes !== null
        ? t("cadence.custom", { hours: Math.round(source.refreshIntervalMinutes / 60) })
        : null;

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium">{source.name}</div>
          <div className="text-muted-foreground truncate font-mono text-[11px]">
            {[
              cadenceLabel,
              source.paused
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
                  : t("pullPending"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
        </div>
        {/* Delete confirms in place (no second modal — this row also renders
            inside the /open-data active-sources dialog). */}
        {confirmingDelete ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span role="status" className="text-muted-foreground text-xs">
              {t("deleteDialog.title")}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setConfirmingDelete(false)}
            >
              {t("deleteDialog.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() => {
                setConfirmingDelete(false);
                void run(
                  () => deleteDatasetSourceAction(source.id, collectionSlug),
                  t("toastDeleted"),
                );
              }}
            >
              {t("delete")}
            </Button>
          </div>
        ) : (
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
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <CalendarClock /> {t("cadenceMenu")}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuRadioGroup
                      value={cadenceKey ?? ""}
                      onValueChange={(key) => {
                        const preset = DATASET_CADENCE_PRESETS.find((p) => p.key === key);
                        if (preset && preset.minutes !== source.refreshIntervalMinutes) {
                          void run(
                            () =>
                              setDatasetSourceCadenceAction(
                                source.id,
                                preset.minutes,
                                collectionSlug,
                              ),
                            t("toastCadenceChanged"),
                          );
                        }
                      }}
                    >
                      {DATASET_CADENCE_PRESETS.map((preset) => (
                        <DropdownMenuRadioItem key={preset.key} value={preset.key}>
                          {t(`cadence.${preset.key}`)}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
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
        )}
      </div>
    </>
  );
}
