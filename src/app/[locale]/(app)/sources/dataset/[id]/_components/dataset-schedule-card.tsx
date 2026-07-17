"use client";

import { useState } from "react";
import { Pause, Play, RefreshCw, Trash2 } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  deleteDatasetSourceAction,
  setDatasetSourceCadenceAction,
  setDatasetSourcePausedAction,
  triggerDatasetPullAction,
} from "@/app/actions/sources";
import type { ServiceRef } from "@/lib/services/relations";
import { AffectedServicesWarning } from "@/app/[locale]/(app)/_components/service-refs";

/** Mirrors the install wizard's cadence presets (install-entry-dialog.tsx). */
const CADENCES = [
  { value: String(24 * 60), key: "daily" },
  { value: String(7 * 24 * 60), key: "weekly" },
  { value: String(30 * 24 * 60), key: "monthly" },
] as const;

/**
 * Schedule controls for a dataset source: cadence, next pull, pull-now,
 * pause/resume, delete — the same operations the /open-data status dialog
 * offers, so the source is manageable from its own page.
 */
export function DatasetScheduleCard({
  id,
  name,
  collectionSlug,
  paused,
  nextRefreshAt,
  refreshIntervalMinutes,
  services,
}: {
  id: string;
  name: string;
  collectionSlug: string;
  paused: boolean;
  nextRefreshAt: string | null;
  refreshIntervalMinutes: number | null;
  services: ServiceRef[];
}) {
  const t = useTranslations("Sources.dataset.schedule");
  const format = useFormatter();
  const now = useNow();
  const router = useRouter();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmPauseOpen, setConfirmPauseOpen] = useState(false);
  const [pending, setPending] = useState(false);

  const cadenceValue = refreshIntervalMinutes !== null ? String(refreshIntervalMinutes) : null;
  // Off-preset cadences happen (MCP `set_dataset_cadence` takes any minutes in
  // range) — surface the stored value as an extra option instead of blanking.
  const isPreset = CADENCES.some((c) => c.value === cadenceValue);
  const cadenceLabel = (value: string) => {
    const preset = CADENCES.find((c) => c.value === value);
    return preset ? t(`cadence.${preset.key}`) : t("cadence.custom", { count: Number(value) });
  };

  async function act(fn: () => Promise<unknown>, successMessage: string) {
    setPending(true);
    try {
      await fn();
      toast.success(successMessage);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
    } finally {
      setPending(false);
    }
  }

  async function onConfirmDelete() {
    setPending(true);
    try {
      await deleteDatasetSourceAction(id, collectionSlug);
      toast.success(t("toastDeleted"));
      router.push("/sources");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
      setPending(false);
      setConfirmOpen(false);
    }
  }

  return (
    <Card className="grid gap-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <span className="text-muted-foreground font-mono text-[10.5px] tracking-[0.07em] uppercase">
            {t("nextRun")}
          </span>
          <span className="text-sm font-medium">
            {paused
              ? t("paused")
              : nextRefreshAt
                ? format.relativeTime(new Date(nextRefreshAt), now)
                : "—"}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={pending || paused}
            onClick={() =>
              act(() => triggerDatasetPullAction(id, collectionSlug), t("toastPullQueued"))
            }
          >
            <RefreshCw />
            {t("pullNow")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => {
              if (!paused && services.length > 0) {
                setConfirmPauseOpen(true);
                return;
              }
              void act(
                () => setDatasetSourcePausedAction(id, !paused, collectionSlug),
                paused ? t("toastResumed") : t("toastPaused"),
              );
            }}
          >
            {paused ? <Play /> : <Pause />}
            {paused ? t("resume") : t("pause")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="text-destructive hover:text-destructive"
            disabled={pending}
            onClick={() => setConfirmOpen(true)}
          >
            <Trash2 />
            {t("delete")}
          </Button>
        </div>
      </div>

      <div className="grid max-w-xs gap-2">
        <Label htmlFor="datasetCadence">{t("cadenceLabel")}</Label>
        <Select
          value={cadenceValue ?? CADENCES[0].value}
          onValueChange={(v) => {
            if (!v || v === cadenceValue) return;
            void act(
              () => setDatasetSourceCadenceAction(id, Number(v), collectionSlug),
              t("toastCadence"),
            );
          }}
        >
          <SelectTrigger id="datasetCadence" className="w-full">
            <SelectValue>{(v: unknown) => cadenceLabel(String(v))}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {!isPreset && cadenceValue !== null ? (
              <SelectItem value={cadenceValue}>{cadenceLabel(cadenceValue)}</SelectItem>
            ) : null}
            {CADENCES.map((c) => (
              <SelectItem key={c.value} value={c.value}>
                {t(`cadence.${c.key}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        contentClassName="sm:max-w-sm"
        title={t("deleteTitle")}
        descriptionClassName="grid gap-2"
        description={
          <>
            <span>{t("deleteBody", { name })}</span>
            <AffectedServicesWarning services={services} anchor="knowledge" />
          </>
        }
        destructive
        pending={pending}
        confirmLabel={pending ? t("deleting") : t("deleteConfirm")}
        onConfirm={onConfirmDelete}
      />
      <ConfirmDialog
        open={confirmPauseOpen}
        onOpenChange={setConfirmPauseOpen}
        contentClassName="sm:max-w-sm"
        title={t("pauseTitle")}
        descriptionClassName="grid gap-2"
        description={
          <>
            <span>{t("pauseBody", { name })}</span>
            <AffectedServicesWarning services={services} anchor="knowledge" />
          </>
        }
        pending={pending}
        confirmLabel={t("pauseConfirm")}
        onConfirm={() =>
          act(() => setDatasetSourcePausedAction(id, true, collectionSlug), t("toastPaused")).then(
            () => setConfirmPauseOpen(false),
          )
        }
      />
    </Card>
  );
}
