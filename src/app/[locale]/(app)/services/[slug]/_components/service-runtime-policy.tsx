"use client";

/**
 * The service's runtime policy — WHICH models and retrieval settings its
 * channels run on, as opposed to what they may reach.
 *
 * Collapsed by default and closed on a service that overrides nothing, because
 * the deployment defaults are the right answer for almost every service and the
 * four-step builder deliberately never asks about this. It opens expanded the
 * moment anything IS overridden: a pinned model changes what the channels serve,
 * so it must never be invisible.
 *
 * Every row states which of the three states it is in — inherited, pinned, or
 * off — because "inherit" and "disabled" look identical if you only render the
 * effective model name, and they are opposite intents.
 */
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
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
  overrides: number;
};

type AxisKey = "completion" | "groundedness" | "rerank" | "transcription";

const AXIS_ORDER: AxisKey[] = ["completion", "groundedness", "rerank", "transcription"];

export function ServiceRuntimePolicySection({
  slug,
  policy,
  completionModels,
  rerankModels,
  transcriptionModels,
  hasLiveChannels,
  disabled = false,
}: {
  slug: string;
  policy: ServiceRuntimePolicyView;
  completionModels: PolicyModelOption[];
  rerankModels: PolicyModelOption[];
  transcriptionModels: PolicyModelOption[];
  /** Drives the "this changes live channels" warning, which is only true then. */
  hasLiveChannels: boolean;
  disabled?: boolean;
}) {
  const t = useTranslations("Services.runtimePolicy");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [draft, setDraft] = useState(policy);

  const optionsFor = (axis: AxisKey): PolicyModelOption[] =>
    axis === "rerank"
      ? rerankModels
      : axis === "transcription"
        ? transcriptionModels
        : completionModels;

  function save(patch: Record<string, unknown>) {
    startTransition(async () => {
      try {
        await setServiceRuntimePolicyAction(slug, patch);
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      }
    });
  }

  function setAxis(axis: AxisKey, mode: RuntimePolicyMode, modelId: string | null) {
    const next = { ...draft, [axis]: { ...draft[axis], mode, modelId } };
    setDraft(next);
    save({ [axis]: mode === "pinned" ? { mode, modelId } : { mode } });
  }

  function reset() {
    startTransition(async () => {
      try {
        await clearServiceRuntimePolicyAction(slug);
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      }
    });
  }

  return (
    <Collapsible defaultOpen={policy.overrides > 0}>
      <Card padding="none" className="overflow-hidden">
        <CollapsibleTrigger className="hover:bg-surface-2/60 flex w-full items-center justify-between gap-4 px-5 py-3.5 transition-colors [&[data-panel-open]>span>svg.chevron]:rotate-180">
          <span className="text-foreground flex items-center gap-2 font-mono text-[10.5px] tracking-[0.08em] uppercase">
            <SlidersHorizontal className="size-4" strokeWidth={1.75} aria-hidden />
            {t("title")}
          </span>
          <span className="text-muted-foreground flex items-center gap-2 font-mono text-[10.5px] tracking-[0.08em] uppercase">
            <span className="hidden sm:inline">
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

            {AXIS_ORDER.map((axis) => {
              const view = draft[axis];
              const options = optionsFor(axis);
              return (
                <div key={axis} className="grid gap-2 px-5 py-3.5 sm:grid-cols-[220px_1fr]">
                  <div className="grid gap-0.5">
                    <Label className="text-[13px]">{t(`axis.${axis}.label`)}</Label>
                    <p className="text-muted-foreground text-[11.5px] leading-snug">
                      {t(`axis.${axis}.hint`)}
                    </p>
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
                      disabled={disabled || pending}
                    >
                      <SelectTrigger className="w-full sm:w-[280px]">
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
                  </div>
                </div>
              );
            })}

            {/* Retrieval policy that is not a model choice. */}
            <div className="grid gap-2 px-5 py-3.5 sm:grid-cols-[220px_1fr]">
              <div className="grid gap-0.5">
                <Label className="text-[13px]">{t("axis.authorityFloor.label")}</Label>
                <p className="text-muted-foreground text-[11.5px] leading-snug">
                  {t("axis.authorityFloor.hint")}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={draft.authorityFloor ?? "none"}
                  onValueChange={(value) => {
                    const floor = value === "none" ? null : (value as AuthorityTier);
                    setDraft({ ...draft, authorityFloor: floor });
                    save({ authorityFloor: floor });
                  }}
                  disabled={disabled || pending}
                >
                  <SelectTrigger className="w-full sm:w-[280px]">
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
              </div>
            </div>

            <div className="flex items-start justify-between gap-4 px-5 py-3.5">
              <div className="grid gap-0.5">
                <Label className="text-[13px]">{t("axis.noMix.label")}</Label>
                <p className="text-muted-foreground text-[11.5px] leading-snug">
                  {t("axis.noMix.hint")}
                </p>
              </div>
              <Switch
                checked={draft.noMix}
                onCheckedChange={(checked) => {
                  setDraft({ ...draft, noMix: checked });
                  save({ noMix: checked });
                }}
                disabled={disabled || pending}
                aria-label={t("axis.noMix.label")}
              />
            </div>

            {hasLiveChannels ? (
              <p className="text-warning bg-warning-muted/40 flex items-start gap-2 px-5 py-2.5 text-[12px] leading-relaxed">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                {t("liveWarning")}
              </p>
            ) : null}

            {policy.overrides > 0 ? (
              <div className="flex justify-end px-5 py-3">
                <Button variant="ghost" size="sm" onClick={reset} disabled={disabled || pending}>
                  {t("reset")}
                </Button>
              </div>
            ) : null}
          </div>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}
