"use client";

/**
 * The service's runtime policy — WHICH models and retrieval settings its
 * channels run on, as opposed to what they may reach.
 *
 * Always collapsed by default, because the deployment defaults are the right
 * answer for almost every service and the four-step builder deliberately never
 * asks about this. An overriding service is still never invisible: the header
 * summary counts its deviations even while closed.
 *
 * Every row states which of the three states it is in — inherited, pinned, or
 * off — because "inherit" and "disabled" look identical if you only render the
 * effective model name, and they are opposite intents. Rows no enabled
 * behavior consumes (the transcription model on a service without audio, say)
 * are dimmed and say so, since changing them alters nothing on the wire.
 *
 * Saves are per-control and instant, so the feedback loop is explicit: each
 * row shows its own pending/"saved" state, saves are queued in order (the
 * server merge is read-modify-write, so two concurrent patches would lose
 * one), a failed save reverts the row to the last server truth, and the draft
 * resyncs whenever the server prop changes (covers edits made via the API or
 * admin chat while the pane is open).
 */
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Check, ChevronDown, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { InlineConfirm } from "@/components/ui/inline-confirm";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  clearServiceRuntimePolicyAction,
  setServiceRuntimePolicyAction,
} from "@/app/actions/services";
import { AUTHORITY_TIERS, type AuthorityTier } from "@/lib/authority/tiers";
import type { RuntimePolicyMode } from "@/lib/runtime/policy-modes";
import { policyControlInUse, type RuntimePolicyControl } from "@/lib/services/capability-groups";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import { cn } from "@/lib/utils";

export type PolicyModelOption = { id: string; name: string };

/** One model axis as the page hands it to this component. */
export type PolicyAxisView = {
  mode: RuntimePolicyMode;
  modelId: string | null;
  /** What the axis resolves to right now, for the inherited/effective label. */
  effectiveName: string | null;
};

export type ServiceRuntimePolicyView = {
  completion: PolicyAxisView;
  transcription: PolicyAxisView;
  groundedness: PolicyAxisView;
  rerank: PolicyAxisView;
  authorityFloor: AuthorityTier | null;
  noMix: boolean;
  /** Declared sampling override (percent), or null = inherit the default. */
  groundednessSamplePercent: number | null;
  /** Rich result UI (MCP Apps widgets) on the service's channels. */
  resultUi: boolean;
  overrides: number;
};

type AxisKey = "completion" | "groundedness" | "rerank" | "transcription";

const AXIS_ORDER: AxisKey[] = ["completion", "groundedness", "rerank", "transcription"];

/** Sampling presets below the 100% default; picking 100 clears the override. */
const SAMPLE_PRESETS = [50, 25, 10, 5];

/** Transient per-row "saved" acknowledgment lifetime. */
const SAVED_MS = 2000;

export function ServiceRuntimePolicySection({
  slug,
  policy,
  capabilities,
  completionModels,
  rerankModels,
  transcriptionModels,
  hasLiveChannels,
  disabled = false,
}: {
  slug: string;
  policy: ServiceRuntimePolicyView;
  /** The service's capability scope — decides which policy rows are live. */
  capabilities: Capability[];
  completionModels: PolicyModelOption[];
  rerankModels: PolicyModelOption[];
  transcriptionModels: PolicyModelOption[];
  /** Drives the "this changes live channels" warning, which is only true then. */
  hasLiveChannels: boolean;
  disabled?: boolean;
}) {
  const t = useTranslations("Services.runtimePolicy");
  const router = useRouter();
  const [draft, setDraft] = useState(policy);
  const [open, setOpen] = useState(false);
  const [savingKeys, setSavingKeys] = useState<ReadonlySet<string>>(new Set());
  const [savedKey, setSavedKey] = useState<string | null>(null);

  // Saves run strictly in order: the server applies a patch as
  // load-current-merge-write, so two in-flight patches would lose one axis.
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const policyRef = useRef(policy);

  // Resync the draft whenever the server prop changes (our own refresh landing,
  // or an external edit) — but never mid-save, which would clobber the local edit.
  const policyKey = JSON.stringify(policy);
  const lastSyncedRef = useRef(policyKey);
  useEffect(() => {
    policyRef.current = policy;
    if (lastSyncedRef.current === policyKey || savingKeys.size > 0) return;
    lastSyncedRef.current = policyKey;
    setDraft(policy);
  }, [policy, policyKey, savingKeys]);

  const optionsFor = (axis: AxisKey): PolicyModelOption[] =>
    axis === "rerank"
      ? rerankModels
      : axis === "transcription"
        ? transcriptionModels
        : completionModels;

  function enqueue(key: string, run: () => Promise<void>) {
    setSavingKeys((prev) => new Set(prev).add(key));
    queueRef.current = queueRef.current.then(async () => {
      try {
        await run();
        router.refresh();
        setSavedKey(key);
        if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
        savedTimerRef.current = setTimeout(() => setSavedKey(null), SAVED_MS);
      } catch (error) {
        // Never display a value the server rejected: back to the last server
        // truth for the whole draft (the refresh-resync settles any residue).
        setDraft(policyRef.current);
        toast.error(error instanceof Error ? error.message : String(error));
      } finally {
        setSavingKeys((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    });
  }

  function save(key: string, patch: Record<string, unknown>) {
    enqueue(key, async () => {
      await setServiceRuntimePolicyAction(slug, patch);
    });
  }

  function setAxis(axis: AxisKey, mode: RuntimePolicyMode, modelId: string | null) {
    setDraft({ ...draft, [axis]: { ...draft[axis], mode, modelId } });
    save(axis, { [axis]: mode === "pinned" ? { mode, modelId } : { mode } });
  }

  function reset() {
    enqueue("reset", async () => {
      await clearServiceRuntimePolicyAction(slug);
    });
  }

  const anySaving = savingKeys.size > 0;

  /** Row-scoped saved tick, announced to assistive tech. */
  const savedTick = (key: string) =>
    savedKey === key ? (
      <span role="status" className="text-success flex items-center gap-1 text-[11px] font-medium">
        <Check className="size-3.5" aria-hidden />
        {t("saved")}
      </span>
    ) : null;

  // A control no enabled behavior consumes stays editable — pinning ahead of
  // enabling the behavior is legitimate — but it changes nothing on the wire
  // right now. Dim it AND say so in text, never by contrast alone.
  const inactive = (control: RuntimePolicyControl) => !policyControlInUse(control, capabilities);
  const inactiveNote = (control: RuntimePolicyControl) =>
    inactive(control) ? (
      <p className="text-muted-foreground text-[11px] leading-snug italic">{t("inactiveNote")}</p>
    ) : null;

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <Card padding="none" className="overflow-hidden">
        <CollapsibleTrigger className="hover:bg-surface-2/60 flex w-full items-center justify-between gap-4 px-5 py-3.5 transition-colors [&[data-panel-open]>span>svg.chevron]:rotate-180">
          <span className="text-foreground flex items-center gap-2 font-mono text-[10.5px] tracking-[0.08em] uppercase">
            <SlidersHorizontal className="size-4" strokeWidth={1.75} aria-hidden />
            {t("title")}
          </span>
          <span className="text-muted-foreground flex items-center gap-2 font-mono text-[10.5px] tracking-[0.08em] uppercase">
            <span>
              {policy.overrides === 0
                ? t("summaryDefaults")
                : t("summaryOverrides", { count: policy.overrides })}
            </span>
            <ChevronDown className="chevron size-4 transition-transform" aria-hidden />
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="divide-border-subtle border-border-subtle grid divide-y border-t">
            <p className="text-muted-foreground px-5 py-3 text-[12px] leading-relaxed">
              {t("lede")}
            </p>

            {/* Consequence first: the warning reads BEFORE the controls. */}
            {hasLiveChannels ? (
              <p className="text-warning bg-warning-muted/40 flex items-start gap-2 px-5 py-2.5 text-[12px] leading-relaxed">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                {t("liveWarning")}
              </p>
            ) : null}

            {AXIS_ORDER.map((axis) => {
              const view = draft[axis];
              const options = optionsFor(axis);
              return (
                <div key={axis} className="grid gap-2 px-5 py-3.5 sm:grid-cols-[220px_1fr]">
                  <div className="grid gap-0.5">
                    <Label
                      htmlFor={`runtime-policy-${axis}`}
                      className={cn("text-[13px]", inactive(axis) && "text-muted-foreground")}
                    >
                      {t(`axis.${axis}.label`)}
                    </Label>
                    <p
                      id={`runtime-policy-${axis}-hint`}
                      className="text-muted-foreground text-[11.5px] leading-snug"
                    >
                      {t(`axis.${axis}.hint`)}
                    </p>
                    {inactiveNote(axis)}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      value={view.mode === "pinned" ? (view.modelId ?? "") : view.mode}
                      onValueChange={(value) => {
                        if (value === "inherit" || value === "disabled") {
                          setAxis(axis, value, null);
                        } else {
                          setAxis(axis, "pinned", value);
                        }
                      }}
                      disabled={disabled || savingKeys.has(axis)}
                    >
                      <SelectTrigger
                        id={`runtime-policy-${axis}`}
                        aria-describedby={`runtime-policy-${axis}-hint`}
                        className={cn("w-full sm:w-[280px]", inactive(axis) && "opacity-60")}
                      >
                        <SelectValue>
                          {(value) => {
                            if (value === "inherit") {
                              return view.effectiveName
                                ? t("modeInheritNamed", { model: view.effectiveName })
                                : t("modeInheritNone");
                            }
                            if (value === "disabled") return t("modeDisabled");
                            return options.find((m) => m.id === value)?.name ?? t("modeUnknown");
                          }}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="inherit">
                          {view.effectiveName
                            ? t("modeInheritNamed", { model: view.effectiveName })
                            : t("modeInheritNone")}
                        </SelectItem>
                        <SelectItem value="disabled">{t("modeDisabled")}</SelectItem>
                        {options.map((model) => (
                          <SelectItem key={model.id} value={model.id}>
                            {model.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {view.mode !== "inherit" ? (
                      <Badge variant="soft" className="font-mono text-[10px]">
                        {view.mode === "disabled" ? t("badgeOff") : t("badgePinned")}
                      </Badge>
                    ) : null}
                    {savedTick(axis)}
                  </div>
                </div>
              );
            })}

            {/* Sampling share for the groundedness scorer — percent, not a model. */}
            <div className="grid gap-2 px-5 py-3.5 sm:grid-cols-[220px_1fr]">
              <div className="grid gap-0.5">
                <Label
                  htmlFor="runtime-policy-sample"
                  className={cn(
                    "text-[13px]",
                    inactive("groundednessSample") && "text-muted-foreground",
                  )}
                >
                  {t("axis.groundednessSample.label")}
                </Label>
                <p
                  id="runtime-policy-sample-hint"
                  className="text-muted-foreground text-[11.5px] leading-snug"
                >
                  {t("axis.groundednessSample.hint")}
                </p>
                {inactiveNote("groundednessSample")}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={
                    draft.groundednessSamplePercent === null
                      ? "inherit"
                      : String(draft.groundednessSamplePercent)
                  }
                  onValueChange={(value) => {
                    // 100% IS the default — picking it clears the override
                    // instead of declaring a no-op deviation.
                    const percent = value === "inherit" || value === "100" ? null : Number(value);
                    setDraft({ ...draft, groundednessSamplePercent: percent });
                    save("sample", { groundednessSamplePercent: percent });
                  }}
                  disabled={disabled || savingKeys.has("sample")}
                >
                  <SelectTrigger
                    id="runtime-policy-sample"
                    aria-describedby="runtime-policy-sample-hint"
                    className={cn(
                      "w-full sm:w-[280px]",
                      inactive("groundednessSample") && "opacity-60",
                    )}
                  >
                    <SelectValue>
                      {(value) => (value === "inherit" ? t("sampleDefault") : `${value} %`)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="inherit">{t("sampleDefault")}</SelectItem>
                    {SAMPLE_PRESETS.map((percent) => (
                      <SelectItem key={percent} value={String(percent)}>
                        {percent} %
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {draft.groundednessSamplePercent !== null ? (
                  <Badge variant="soft" className="font-mono text-[10px]">
                    {t("badgePinned")}
                  </Badge>
                ) : null}
                {savedTick("sample")}
              </div>
            </div>

            {/* Retrieval policy that is not a model choice. */}
            <div className="grid gap-2 px-5 py-3.5 sm:grid-cols-[220px_1fr]">
              <div className="grid gap-0.5">
                <Label
                  htmlFor="runtime-policy-floor"
                  className={cn(
                    "text-[13px]",
                    inactive("authorityFloor") && "text-muted-foreground",
                  )}
                >
                  {t("axis.authorityFloor.label")}
                </Label>
                <p
                  id="runtime-policy-floor-hint"
                  className="text-muted-foreground text-[11.5px] leading-snug"
                >
                  {t("axis.authorityFloor.hint")}
                </p>
                {inactiveNote("authorityFloor")}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={draft.authorityFloor ?? "none"}
                  onValueChange={(value) => {
                    const floor = value === "none" ? null : (value as AuthorityTier);
                    setDraft({ ...draft, authorityFloor: floor });
                    save("floor", { authorityFloor: floor });
                  }}
                  disabled={disabled || savingKeys.has("floor")}
                >
                  <SelectTrigger
                    id="runtime-policy-floor"
                    aria-describedby="runtime-policy-floor-hint"
                    className={cn(
                      "w-full sm:w-[280px]",
                      inactive("authorityFloor") && "opacity-60",
                    )}
                  >
                    <SelectValue>
                      {(value) =>
                        value === "none" ? t("floorNone") : t(`floor.${value as AuthorityTier}`)
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{t("floorNone")}</SelectItem>
                    {AUTHORITY_TIERS.map((tier) => (
                      <SelectItem key={tier} value={tier}>
                        {t(`floor.${tier}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {savedTick("floor")}
              </div>
            </div>

            <div className="flex items-start justify-between gap-4 px-5 py-3.5">
              <div className="grid gap-0.5">
                <Label
                  htmlFor="runtime-policy-no-mix"
                  className={cn("text-[13px]", inactive("noMix") && "text-muted-foreground")}
                >
                  {t("axis.noMix.label")}
                </Label>
                <p
                  id="runtime-policy-no-mix-hint"
                  className="text-muted-foreground text-[11.5px] leading-snug"
                >
                  {t("axis.noMix.hint")}
                </p>
                {inactiveNote("noMix")}
              </div>
              <div className="flex items-center gap-2">
                {savedTick("noMix")}
                <Switch
                  id="runtime-policy-no-mix"
                  aria-describedby="runtime-policy-no-mix-hint"
                  className={cn(inactive("noMix") && "opacity-60")}
                  checked={draft.noMix}
                  onCheckedChange={(checked) => {
                    setDraft({ ...draft, noMix: checked });
                    save("noMix", { noMix: checked });
                  }}
                  disabled={disabled || savingKeys.has("noMix")}
                />
              </div>
            </div>

            <div className="flex items-start justify-between gap-4 px-5 py-3.5">
              <div className="grid gap-0.5">
                <Label htmlFor="runtime-policy-result-ui" className="text-[13px]">
                  {t("axis.resultUi.label")}
                </Label>
                <p
                  id="runtime-policy-result-ui-hint"
                  className="text-muted-foreground text-[11.5px] leading-snug"
                >
                  {t("axis.resultUi.hint")}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {savedTick("resultUi")}
                <Switch
                  id="runtime-policy-result-ui"
                  aria-describedby="runtime-policy-result-ui-hint"
                  checked={draft.resultUi}
                  onCheckedChange={(checked) => {
                    setDraft({ ...draft, resultUi: checked });
                    // Off IS the default — write null so switching back does
                    // not linger as a declared "override" in the summary.
                    save("resultUi", { resultUi: checked ? true : null });
                  }}
                  disabled={disabled || savingKeys.has("resultUi")}
                />
              </div>
            </div>

            {policy.overrides > 0 ? (
              <div className="flex items-center justify-end gap-2 px-5 py-3">
                {savedTick("reset")}
                <InlineConfirm
                  label={t("reset")}
                  prompt={t("resetPrompt")}
                  confirmLabel={t("resetConfirm")}
                  cancelLabel={t("resetCancel")}
                  variant="ghost"
                  onConfirm={reset}
                  disabled={disabled || anySaving}
                />
              </div>
            ) : null}
          </div>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}
