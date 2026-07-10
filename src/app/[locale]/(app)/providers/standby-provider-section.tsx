"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { ArrowLeftRight, CircleAlert, CircleCheck, Info, LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { InlineConfirm } from "@/components/ui/inline-confirm";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  checkStandbyModelCatalogAction,
  setEmbeddingModelStandbyAction,
  setTranscriptionModelStandbyAction,
  swapEmbeddingModelProviderAction,
  swapTranscriptionModelProviderAction,
} from "@/app/actions/providers";
import type { CatalogCheckResult } from "@/lib/providers/provider-catalog";
import {
  localityClearance,
  sensitivityRank,
  type DataLocality,
} from "@/lib/confidentiality/levels";
import { useLocalityLabel } from "@/components/confidentiality/locality-badge";
import { useSensitivityLabel } from "@/components/confidentiality/sensitivity-badge";

export type StandbyCredentialOption = { id: string; label: string; dataLocality: DataLocality };

const NONE = "none";

type CatalogState =
  | { state: "idle" }
  | { state: "checking"; credentialId: string }
  | { state: "done"; credentialId: string; result: CatalogCheckResult };

/**
 * Same-model standby provider configuration, shared by the embedding and
 * transcription edit dialogs. Picking a candidate immediately asks the
 * provider's models catalog whether it serves this model — and under which
 * wire id, since hosts may publish the same weights under a prefixed name
 * (the confirmed variant id is stored as `standby_model_name`). The check
 * is advisory: saving an embedding standby still runs the same-weights
 * probe server-side (the toast reports the measured similarity);
 * transcription standbys save without a probe. The swap button exchanges
 * active and standby (wire ids travel along), so swapping back is the
 * same click.
 */
export function StandbyProviderSection({
  kind,
  modelId,
  modelName,
  activeCredentialId,
  standbyCredentialId,
  standbyModelName,
  credentials,
}: {
  kind: "embedding" | "transcription";
  modelId: string;
  modelName: string;
  activeCredentialId: string;
  standbyCredentialId: string | null;
  standbyModelName: string | null;
  credentials: StandbyCredentialOption[];
}) {
  const t = useTranslations("Providers.standby");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [selection, setSelection] = useState<string>(standbyCredentialId ?? NONE);
  const [busy, setBusy] = useState(false);
  const [catalog, setCatalog] = useState<CatalogState>({ state: "idle" });
  const [variantId, setVariantId] = useState<string | null>(null);
  // Monotonic request tag so a slow catalog response can never clobber the
  // state of a newer selection.
  const requestSeq = useRef(0);

  const labelFor = (id: string) =>
    id === NONE ? t("none") : (credentials.find((c) => c.id === id)?.label ?? id);
  const options = credentials.filter((c) => c.id !== activeCredentialId);
  const activeLabel = labelFor(activeCredentialId);
  const unchanged = selection === (standbyCredentialId ?? NONE);

  // Locality clearance guard: the same-weights probe proves the standby serves
  // the same MODEL, but says nothing about where the data goes. A standby whose
  // credential has a lower clearance than the active one means a swap silently
  // downgrades what the model may process — surface that before it bites.
  const localityLabel = useLocalityLabel();
  const sensitivityLabel = useSensitivityLabel();
  const localityOf = (id: string | null) =>
    credentials.find((c) => c.id === id)?.dataLocality ?? null;
  const activeLocality = localityOf(activeCredentialId);
  const clearanceDowngrade = (id: string | null) => {
    const loc = localityOf(id);
    if (!loc || !activeLocality) return null;
    const clearance = localityClearance(loc);
    if (sensitivityRank(clearance) >= sensitivityRank(localityClearance(activeLocality))) {
      return null;
    }
    return { locality: loc, clearance };
  };
  // Unsaved pick: warn under the select. Saved standby: warn at the swap row.
  const pickDowngrade =
    selection !== NONE && selection !== standbyCredentialId ? clearanceDowngrade(selection) : null;
  const swapDowngrade = clearanceDowngrade(standbyCredentialId);

  async function onSelect(next: string) {
    setSelection(next);
    setVariantId(null);
    const seq = ++requestSeq.current;
    if (next === NONE || next === standbyCredentialId) {
      // Nothing to check: cleared, or re-picked the already-saved standby.
      setCatalog({ state: "idle" });
      return;
    }
    setCatalog({ state: "checking", credentialId: next });
    try {
      const result = await checkStandbyModelCatalogAction(next, modelName);
      if (requestSeq.current !== seq) return;
      setCatalog({ state: "done", credentialId: next, result });
      if (result.status === "variant") setVariantId(result.candidates[0] ?? null);
    } catch {
      if (requestSeq.current !== seq) return;
      setCatalog({ state: "done", credentialId: next, result: { status: "unknown" } });
    }
  }

  async function onSave() {
    setBusy(true);
    try {
      const next = selection === NONE ? null : selection;
      const wireId =
        next !== null &&
        catalog.state === "done" &&
        catalog.credentialId === next &&
        catalog.result.status === "variant"
          ? variantId
          : null;
      if (kind === "embedding") {
        const result = await setEmbeddingModelStandbyAction(modelId, next, wireId);
        if (next === null) {
          toast.success(t("toastCleared"));
        } else {
          const sim = result.probe?.minSimilarity;
          if (wireId != null) {
            toast.success(
              sim != null
                ? t("toastVerifiedVariant", { sim: sim.toFixed(4), id: wireId })
                : t("toastSavedVariant", { id: wireId }),
            );
          } else {
            toast.success(
              sim != null ? t("toastVerified", { sim: sim.toFixed(4) }) : t("toastSaved"),
            );
          }
        }
      } else {
        await setTranscriptionModelStandbyAction(modelId, next, wireId);
        toast.success(
          next === null
            ? t("toastCleared")
            : wireId != null
              ? t("toastSavedVariant", { id: wireId })
              : t("toastSaved"),
        );
      }
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastSaveFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function onSwap() {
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

  const checking = catalog.state === "checking";
  const catalogResult =
    catalog.state === "done" && catalog.credentialId === selection ? catalog.result : null;

  return (
    <div className="grid gap-2 rounded-md border p-3">
      <div className="grid gap-0.5">
        <Label>{t("sectionLabel")}</Label>
        <p className="text-muted-foreground text-xs">
          {kind === "embedding" ? t("help") : t("helpTranscription")}
        </p>
      </div>
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <Select value={selection} onValueChange={(v) => v && onSelect(v)}>
          <SelectTrigger className="w-full">
            <SelectValue>{(v: string) => labelFor(v)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>{t("none")}</SelectItem>
            {options.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.label}
                <span className="text-muted-foreground"> · {localityLabel(c.dataLocality)}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          type="button"
          variant="outline"
          disabled={busy || unchanged || checking}
          onClick={onSave}
        >
          {busy ? t("saving") : t("save")}
        </Button>
      </div>
      <div role="status" aria-live="polite" className="grid gap-2 empty:hidden">
        {pickDowngrade ? (
          <p className="text-warning flex items-start gap-1.5 text-xs">
            <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            {t("localityDowngrade", {
              locality: localityLabel(pickDowngrade.locality),
              clearance: sensitivityLabel(pickDowngrade.clearance),
              active: localityLabel(activeLocality ?? "external"),
            })}
          </p>
        ) : null}
        {checking ? (
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <LoaderCircle aria-hidden className="size-3.5 animate-spin" />
            {t("checking")}
          </p>
        ) : null}
        {catalogResult?.status === "exact" ? (
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <CircleCheck aria-hidden className="text-success size-3.5" />
            {t("catalogExact", { model: modelName })}
          </p>
        ) : null}
        {catalogResult?.status === "variant" ? (
          <div className="grid gap-1.5">
            {catalogResult.candidates.length > 1 ? (
              <>
                <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                  <Info aria-hidden className="size-3.5" />
                  {t("catalogVariantPick")}
                </p>
                <Select value={variantId ?? ""} onValueChange={(v) => v && setVariantId(v)}>
                  <SelectTrigger aria-label={t("catalogVariantPick")} className="w-full">
                    <SelectValue>{(v: string) => v}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {catalogResult.candidates.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </>
            ) : null}
            {variantId ? (
              <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                <Info aria-hidden className="size-3.5" />
                {t("catalogVariant", { id: variantId })}
              </p>
            ) : null}
          </div>
        ) : null}
        {catalogResult?.status === "not_found" ? (
          <p className="text-warning flex items-center gap-1.5 text-xs">
            <CircleAlert aria-hidden className="size-3.5" />
            {t("catalogNotFound", { model: modelName })}
          </p>
        ) : null}
        {catalogResult?.status === "unknown" ? (
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <Info aria-hidden className="size-3.5" />
            {t("catalogUnknown")}
          </p>
        ) : null}
        {catalogResult?.status === "unsupported" ? (
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <Info aria-hidden className="size-3.5" />
            {t("catalogUnsupported")}
          </p>
        ) : null}
      </div>
      {standbyCredentialId ? (
        <div className="grid gap-1">
          {standbyModelName ? (
            <p className="text-muted-foreground font-mono text-xs">
              {t("savedWireId", { id: standbyModelName })}
            </p>
          ) : null}
          {swapDowngrade ? (
            <p className="text-warning flex items-start gap-1.5 text-xs">
              <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {t("localitySwapWarning", {
                locality: localityLabel(swapDowngrade.locality),
                clearance: sensitivityLabel(swapDowngrade.clearance),
              })}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-muted-foreground text-xs">
              {t("activeInfo", { label: activeLabel })}
            </p>
            <InlineConfirm
              label={
                <>
                  <ArrowLeftRight />
                  {t("swap")}
                </>
              }
              prompt={t("swapConfirmTitle")}
              confirmLabel={t("swap")}
              cancelLabel={tCommon("cancel")}
              disabled={busy}
              onConfirm={() => void onSwap()}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
