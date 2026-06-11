"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { ArrowLeftRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  setEmbeddingModelStandbyAction,
  setTranscriptionModelStandbyAction,
  swapEmbeddingModelProviderAction,
  swapTranscriptionModelProviderAction,
} from "@/app/actions/providers";

export type StandbyCredentialOption = { id: string; label: string };

const NONE = "none";

/**
 * Same-model standby provider configuration, shared by the embedding and
 * transcription edit dialogs. Saving an embedding standby runs the
 * same-weights probe server-side (the toast reports the measured
 * similarity); transcription standbys save without a probe. The swap
 * button exchanges active and standby, so swapping back is the same click.
 */
export function StandbyProviderSection({
  kind,
  modelId,
  activeCredentialId,
  standbyCredentialId,
  credentials,
}: {
  kind: "embedding" | "transcription";
  modelId: string;
  activeCredentialId: string;
  standbyCredentialId: string | null;
  credentials: StandbyCredentialOption[];
}) {
  const t = useTranslations("Providers.standby");
  const router = useRouter();
  const [selection, setSelection] = useState<string>(standbyCredentialId ?? NONE);
  const [busy, setBusy] = useState(false);

  const labelFor = (id: string) =>
    id === NONE ? t("none") : (credentials.find((c) => c.id === id)?.label ?? id);
  const options = credentials.filter((c) => c.id !== activeCredentialId);
  const activeLabel = labelFor(activeCredentialId);
  const unchanged = selection === (standbyCredentialId ?? NONE);

  async function onSave() {
    setBusy(true);
    try {
      const next = selection === NONE ? null : selection;
      if (kind === "embedding") {
        const result = await setEmbeddingModelStandbyAction(modelId, next);
        if (next === null) {
          toast.success(t("toastCleared"));
        } else {
          const sim = result.probe?.minSimilarity;
          toast.success(
            sim != null ? t("toastVerified", { sim: sim.toFixed(4) }) : t("toastSaved"),
          );
        }
      } else {
        await setTranscriptionModelStandbyAction(modelId, next);
        toast.success(next === null ? t("toastCleared") : t("toastSaved"));
      }
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastSaveFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function onSwap() {
    if (!confirm(t("swapConfirm"))) return;
    setBusy(true);
    try {
      if (kind === "embedding") {
        await swapEmbeddingModelProviderAction(modelId);
      } else {
        await swapTranscriptionModelProviderAction(modelId);
      }
      toast.success(t("toastSwapped"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastSwapFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-2 rounded-md border p-3">
      <div className="grid gap-0.5">
        <Label>{t("sectionLabel")}</Label>
        <p className="text-muted-foreground text-xs">
          {kind === "embedding" ? t("help") : t("helpTranscription")}
        </p>
      </div>
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <Select value={selection} onValueChange={(v) => v && setSelection(v)}>
          <SelectTrigger className="w-full">
            <SelectValue>{(v: string) => labelFor(v)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>{t("none")}</SelectItem>
            {options.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button type="button" variant="outline" disabled={busy || unchanged} onClick={onSave}>
          {busy ? t("saving") : t("save")}
        </Button>
      </div>
      {standbyCredentialId ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-muted-foreground text-xs">{t("activeInfo", { label: activeLabel })}</p>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onSwap}>
            <ArrowLeftRight />
            {t("swap")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
