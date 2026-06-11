"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { KeyRound } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { createApiKeyAction } from "@/app/actions/api-keys";
import { stashBearer } from "./_components/bearer-handoff";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import type { ApiKeySurface } from "@/lib/auth/surfaces";
import {
  chatModelRelevant,
  ScopeFields,
  SurfacesField,
  transcriptionModelRelevant,
  type CollectionOption,
  type ToolExposure,
} from "./_components/scope-fields";
import type { ModelSelectOption } from "@/app/[locale]/(app)/mcp-servers/_components/model-select";
import {
  WizardRail,
  WizardReviewRow,
  WizardStepHeader,
  type WizardStepItem,
} from "../_components/wizard";

type WizardStep = 1 | 2 | 3;
const TOTAL_STEPS = 3;

export function NewApiKeyDialog({
  collections,
  completionModels,
  transcriptionModels,
  initialOpen = false,
  initialCollectionIds,
  initialName,
  initialCapabilities,
  onCreated,
  triggerLabel,
  triggerSize,
  triggerVariant,
}: {
  collections: CollectionOption[];
  /**
   * Model-override options. When omitted (the embedded mint flows: collection
   * MCP tab, push source, eval set), the Models section is not rendered and
   * the grant uses the deployment defaults.
   */
  completionModels?: ModelSelectOption[];
  transcriptionModels?: ModelSelectOption[];
  /** Auto-open on mount — used by the Dashboard "Connect an integration" CTA (`?new=1`). */
  initialOpen?: boolean;
  /**
   * Pre-check these collections in step 2 — used when launching the wizard from a
   * Collection's MCP tab so the new grant is scoped to that collection by default.
   * Still editable: the operator can add or remove collections before creating.
   */
  initialCollectionIds?: string[];
  /**
   * Pre-fill the name field — used when launching from a context that implies a
   * sensible default (e.g. a push source page suggests "Push to <source>").
   * Editable.
   */
  initialName?: string;
  /**
   * Pre-check these capabilities in step 2 — used to seed the abilities a grant
   * needs for the launching context (e.g. `ingest` from a push source). Editable.
   */
  initialCapabilities?: Capability[];
  /**
   * When set, the dialog is embedded (e.g. the eval "New grant" flow): on create
   * it calls this with the new grant id instead of navigating to the key page,
   * so the host flow keeps control. The bearer is parked in the in-memory
   * handoff (see bearer-handoff.ts) for the connect panel to consume.
   */
  onCreated?: (id: string) => void;
  triggerLabel?: string;
  triggerSize?: "sm" | "default";
  triggerVariant?: React.ComponentProps<typeof Button>["variant"];
}) {
  const t = useTranslations("ApiKeys");
  const tw = useTranslations("ApiKeys.wizard");
  const tCommon = useTranslations("Common");
  const router = useRouter();

  const [open, setOpen] = useState(initialOpen);
  const [step, setStep] = useState<WizardStep>(1);
  const [name, setName] = useState(initialName ?? "");
  const [surfaces, setSurfaces] = useState<Set<ApiKeySurface>>(() => new Set(["mcp", "rest"]));
  const [selectedCollections, setSelectedCollections] = useState<Set<string>>(
    () => new Set(initialCollectionIds ?? []),
  );
  const [selectedCapabilities, setSelectedCapabilities] = useState<Set<Capability>>(
    () => new Set(initialCapabilities ?? []),
  );
  const [toolExposure, setToolExposure] = useState<ToolExposure>("flat");
  const [completionModelId, setCompletionModelId] = useState("");
  const [transcriptionModelId, setTranscriptionModelId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const showModelOverrides = completionModels !== undefined || transcriptionModels !== undefined;

  function reset() {
    setStep(1);
    setName(initialName ?? "");
    setSurfaces(new Set(["mcp", "rest"]));
    setSelectedCollections(new Set(initialCollectionIds ?? []));
    setSelectedCapabilities(new Set(initialCapabilities ?? []));
    setToolExposure("flat");
    setCompletionModelId("");
    setTranscriptionModelId("");
    setSubmitting(false);
  }

  function close() {
    setOpen(false);
    setTimeout(reset, 200);
  }

  function toggle<T extends string>(setter: React.Dispatch<React.SetStateAction<Set<T>>>) {
    return (id: T) =>
      setter((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
  }
  const toggleCollection = toggle(setSelectedCollections);
  const toggleCapability = toggle(setSelectedCapabilities);

  const step1Valid = name.trim().length > 0 && surfaces.size > 0;

  async function onCreate() {
    if (!step1Valid) {
      setStep(1);
      return;
    }
    setSubmitting(true);
    const cols = selectedCollections.size > 0 ? [...selectedCollections] : undefined;
    const caps = selectedCapabilities.size > 0 ? [...selectedCapabilities] : undefined;
    try {
      // Hidden (capability-irrelevant) pickers never pin a model invisibly.
      const effectiveCompletionModelId = chatModelRelevant(selectedCapabilities)
        ? completionModelId
        : "";
      const effectiveTranscriptionModelId = transcriptionModelRelevant(selectedCapabilities)
        ? transcriptionModelId
        : "";
      const created = await createApiKeyAction({
        name: name.trim(),
        surfaces: [...surfaces],
        collections: cols,
        capabilities: caps,
        toolExposure,
        ...(effectiveCompletionModelId ? { completionModelId: effectiveCompletionModelId } : {}),
        ...(effectiveTranscriptionModelId
          ? { transcriptionModelId: effectiveTranscriptionModelId }
          : {}),
      });
      stashBearer(created.id, created.cleartext);
      toast.success(t("toast.created"));
      close();
      // Embedded: hand the new grant back to the host flow instead of navigating
      // away to the key page (the bearer stays parked in the in-memory handoff).
      if (onCreated) onCreated(created.id);
      else router.push(`/api-keys/${created.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.createFailed"));
      setSubmitting(false);
    }
  }

  function goNext() {
    if (step === 1) {
      if (!step1Valid) return;
      setStep(2);
    } else if (step === 2) {
      setStep(3);
    }
  }

  const railSteps: WizardStepItem[] = [
    { value: 1, title: tw("steps.basics"), description: tw("steps.basicsDescription") },
    { value: 2, title: tw("steps.scope"), description: tw("steps.scopeDescription") },
    { value: 3, title: tw("steps.review"), description: tw("steps.reviewDescription") },
  ];

  return (
    <>
      <Button
        type="button"
        onClick={() => setOpen(true)}
        size={triggerSize}
        variant={triggerVariant}
      >
        {triggerLabel ?? t("page.newButton")}
      </Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="flex h-[min(90vh,760px)] max-h-[90vh] flex-col overflow-hidden p-0 sm:max-w-3xl">
          <div className="grid min-h-0 flex-1 md:grid-cols-[240px_minmax(0,1fr)]">
            <aside className="bg-surface-2/55 border-border flex min-h-0 flex-col gap-5 border-b p-5 md:border-r md:border-b-0">
              <div className="grid gap-2 pr-8 md:pr-0">
                <div className="bg-background ring-border flex size-9 items-center justify-center rounded-lg ring-1">
                  <KeyRound className="text-brand size-4" />
                </div>
                <div className="grid gap-1">
                  <div className="font-heading text-base leading-tight font-medium">
                    {t("newDialog.title")}
                  </div>
                  <p className="text-muted-foreground text-xs leading-relaxed">
                    {tw("sidebarDescription")}
                  </p>
                </div>
              </div>

              <WizardRail
                steps={railSteps}
                current={step}
                onStepSelect={(s) => setStep(s as WizardStep)}
              />

              <div className="border-border bg-background/70 mt-auto hidden rounded-lg border p-3 md:grid md:gap-2">
                <div className="text-muted-foreground font-mono text-[10px] tracking-wide uppercase">
                  {tw("summaryLabel")}
                </div>
                <div className="grid min-w-0 gap-1.5">
                  <div className="truncate text-sm font-medium">
                    {name.trim() || tw("summaryUnnamed")}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {[...surfaces].map((s) => (
                      <Badge key={s} variant="soft" className="font-mono text-[10px]">
                        {t(`list.surface.${s}`)}
                      </Badge>
                    ))}
                    <Badge variant="soft" className="font-mono text-[10px]">
                      {selectedCapabilities.size === 0
                        ? tw("allCapabilities")
                        : t("scope.capabilitiesCount", { count: selectedCapabilities.size })}
                    </Badge>
                    <Badge variant="soft" className="font-mono text-[10px]">
                      {selectedCollections.size === 0
                        ? tw("allCollections")
                        : t("scope.collectionsCount", { count: selectedCollections.size })}
                    </Badge>
                  </div>
                </div>
              </div>
            </aside>

            <div className="grid min-h-0 grid-rows-[1fr_auto]">
              <div className="min-h-0 overflow-y-auto px-5 py-5 md:px-7 md:py-6">
                {step === 1 ? (
                  <div className="grid gap-5">
                    <WizardStepHeader
                      title={tw("step1Title")}
                      description={tw("step1Description")}
                      indicator={tw("stepIndicator", { current: 1, total: TOTAL_STEPS })}
                    />
                    <div className="grid gap-2">
                      <Label htmlFor="api-key-name">{t("newDialog.nameLabel")}</Label>
                      <Input
                        id="api-key-name"
                        autoFocus
                        placeholder={t("newDialog.namePlaceholder")}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                      />
                    </div>

                    <SurfacesField surfaces={surfaces} onChange={setSurfaces} />
                  </div>
                ) : null}

                {step === 2 ? (
                  <div className="grid gap-5">
                    <WizardStepHeader
                      title={tw("step2Title")}
                      description={tw("step2Description")}
                      indicator={tw("stepIndicator", { current: 2, total: TOTAL_STEPS })}
                    />
                    <ScopeFields
                      collections={collections}
                      selectedCollections={selectedCollections}
                      onToggleCollection={toggleCollection}
                      selectedCapabilities={selectedCapabilities}
                      onToggleCapability={toggleCapability}
                      toolExposure={toolExposure}
                      onToolExposureChange={setToolExposure}
                      modelOverrides={
                        showModelOverrides
                          ? {
                              completionModels: completionModels ?? [],
                              transcriptionModels: transcriptionModels ?? [],
                              completionModelId,
                              transcriptionModelId,
                              onCompletionModelChange: setCompletionModelId,
                              onTranscriptionModelChange: setTranscriptionModelId,
                            }
                          : undefined
                      }
                    />
                  </div>
                ) : null}

                {step === 3 ? (
                  <div className="grid gap-5">
                    <WizardStepHeader
                      title={tw("step3Title")}
                      description={tw("step3Description")}
                      indicator={tw("stepIndicator", { current: 3, total: TOTAL_STEPS })}
                    />
                    <div className="border-border bg-card grid gap-3 rounded-lg border p-4">
                      <WizardReviewRow
                        label={t("newDialog.nameLabel")}
                        value={name.trim() || "—"}
                      />
                      <WizardReviewRow
                        label={t("scope.surfacesLabel")}
                        value={[...surfaces].map((s) => t(`list.surface.${s}`)).join(" + ")}
                      />
                      <WizardReviewRow
                        label={t("scope.capabilitiesLabel")}
                        value={
                          selectedCapabilities.size === 0
                            ? tw("allCapabilities")
                            : t("scope.capabilitiesCount", { count: selectedCapabilities.size })
                        }
                      />
                      <WizardReviewRow
                        label={t("scope.collectionsLabel")}
                        value={
                          selectedCollections.size === 0
                            ? tw("allCollections")
                            : t("scope.collectionsCount", { count: selectedCollections.size })
                        }
                      />
                      {showModelOverrides && chatModelRelevant(selectedCapabilities) ? (
                        <WizardReviewRow
                          label={t("scope.chatModelLabel")}
                          value={
                            completionModels?.find((m) => m.id === completionModelId)?.label ??
                            t("scope.modelDefaultOption")
                          }
                        />
                      ) : null}
                      {showModelOverrides && transcriptionModelRelevant(selectedCapabilities) ? (
                        <WizardReviewRow
                          label={t("scope.transcriptionModelLabel")}
                          value={
                            transcriptionModels?.find((m) => m.id === transcriptionModelId)
                              ?.label ?? t("scope.modelDefaultOption")
                          }
                        />
                      ) : null}
                      <WizardReviewRow
                        label={t("scope.exposureLabel")}
                        value={
                          toolExposure === "discovery"
                            ? t("scope.exposureDiscovery")
                            : toolExposure === "code"
                              ? t("scope.exposureCode")
                              : t("scope.exposureFlat")
                        }
                      />
                    </div>
                    <p className="text-muted-foreground text-[12px] leading-snug">
                      {tw("reviewNextHint")}
                    </p>
                  </div>
                ) : null}
              </div>

              <div className="bg-muted/50 border-border flex flex-col-reverse gap-2 border-t p-4 sm:flex-row sm:justify-between">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => (step === 1 ? close() : setStep((step - 1) as WizardStep))}
                  disabled={submitting}
                >
                  {step === 1 ? tCommon("cancel") : tw("back")}
                </Button>
                {step === 3 ? (
                  <Button type="button" onClick={onCreate} disabled={submitting || !step1Valid}>
                    {submitting ? t("newDialog.creating") : t("newDialog.create")}
                  </Button>
                ) : (
                  <Button type="button" onClick={goNext} disabled={step === 1 && !step1Valid}>
                    {tw("next")}
                  </Button>
                )}
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
