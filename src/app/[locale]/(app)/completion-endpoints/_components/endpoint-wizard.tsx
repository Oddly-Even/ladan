"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ChevronDown, Info, MessagesSquare } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Callout } from "@/components/ui/callout";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SelectableList } from "@/components/ui/selectable-list";
import { ModelSelect } from "@/app/[locale]/(app)/mcp-servers/_components/model-select";
import {
  createCompletionEndpointAction,
  updateCompletionEndpointAction,
} from "@/app/actions/completion-endpoints";
import {
  CAPABILITIES,
  isExplicitOnlyCapability,
  type Capability,
} from "@/lib/mcp/tools/capabilities";
import {
  WizardRail,
  WizardReviewRow,
  WizardStepHeader,
  type WizardStepItem,
} from "../../_components/wizard";
import { ServiceOwnerNotice } from "../../_components/service-refs";
import type { CollectionView, EndpointView, ModelView } from "./completion-endpoints-client";

type WizardStep = 1 | 2 | 3 | 4;
const LAST_STEP: WizardStep = 4;

type FormState = {
  name: string;
  slug: string;
  completionModelId: string;
  /** "" ⇒ same as the chat model. */
  toolCompletionModelId: string;
  /** "" ⇒ deployment default. */
  transcriptionModelId: string;
  collectionIds: string[];
  capabilities: Capability[];
  enabled: boolean;
  sessionTtlSeconds: string;
  rateLimitPerIp: string;
  rateLimitWindowSeconds: string;
  chatMaxPerSession: string;
  turnstileEnabled: boolean;
};

const num = (s: string): number | undefined => (s.trim() === "" ? undefined : Number(s));

function emptyForm(modelId: string): FormState {
  return {
    name: "",
    slug: "",
    completionModelId: modelId,
    toolCompletionModelId: "",
    transcriptionModelId: "",
    collectionIds: [],
    capabilities: [],
    enabled: true,
    sessionTtlSeconds: "",
    rateLimitPerIp: "",
    rateLimitWindowSeconds: "",
    chatMaxPerSession: "",
    turnstileEnabled: false,
  };
}

function formFor(ep: EndpointView): FormState {
  return {
    name: ep.name,
    slug: ep.slug,
    completionModelId: ep.completionModelId,
    toolCompletionModelId: ep.toolCompletionModelId ?? "",
    transcriptionModelId: ep.transcriptionModelId ?? "",
    collectionIds: [...ep.collectionIds],
    capabilities: [...(ep.capabilities ?? [])],
    enabled: ep.enabled,
    sessionTtlSeconds: String(ep.sessionTtlSeconds),
    rateLimitPerIp: String(ep.rateLimitPerIp),
    rateLimitWindowSeconds: String(ep.rateLimitWindowSeconds),
    chatMaxPerSession: String(ep.chatMaxPerSession),
    turnstileEnabled: ep.turnstileEnabled,
  };
}

export function EndpointWizard({
  editing,
  open,
  onOpenChange,
  onSaved,
  models,
  transcriptionModels,
  collections,
  turnstileAvailable,
}: {
  editing: EndpointView | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
  models: ModelView[];
  transcriptionModels: ModelView[];
  collections: CollectionView[];
  turnstileAvailable: boolean;
}) {
  const t = useTranslations("CompletionEndpoints");
  const tw = useTranslations("CompletionEndpoints.wizard");
  const tCommon = useTranslations("Common");

  // A service channel's knowledge scope (collections/capabilities) is the
  // service's declaration — the pickers are replaced by the owner notice and
  // the save payload never touches those axes. Operational config (model,
  // limits, Turnstile, naming, enabled) stays editable with an impact notice.
  const ownerService = editing?.service ?? null;

  const [step, setStep] = useState<WizardStep>(1);
  // Highest step reached — lets the rail offer forward jumps once visited (and all
  // steps immediately when editing, since the form is pre-filled and valid).
  const [furthest, setFurthest] = useState<WizardStep>(1);
  const [form, setForm] = useState<FormState>(() => emptyForm(models[0]?.id ?? ""));
  const [submitting, setSubmitting] = useState(false);

  // Re-seed the form whenever the dialog (re)opens for a different target — new vs
  // a specific endpoint. React's sanctioned "reset state when a prop changes"
  // render-phase pattern: when the seed key shifts we reset before paint, no effect.
  const seedKey = open ? (editing ? `edit:${editing.id}` : "new") : null;
  const [seededFor, setSeededFor] = useState<string | null>(null);
  if (seedKey !== seededFor) {
    setSeededFor(seedKey);
    if (seedKey !== null) {
      // Opening (or switching target) — seed the form fresh.
      setForm(editing ? formFor(editing) : emptyForm(models[0]?.id ?? ""));
      setStep(1);
      setFurthest(editing ? LAST_STEP : 1);
      setSubmitting(false);
    }
  }

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  function goTo(next: WizardStep) {
    setStep(next);
    setFurthest((f) => (next > f ? next : f));
  }

  const modelLabel = (id: string) => {
    const m = models.find((x) => x.id === id);
    return m ? `${m.name} (${m.modelName})` : "—";
  };

  const step1Valid =
    form.name.trim() !== "" &&
    (editing != null || form.slug.trim() !== "") &&
    form.completionModelId !== "";

  function close() {
    onOpenChange(false);
  }

  function goNext() {
    if (step === 1 && !step1Valid) return;
    if (step < LAST_STEP) goTo((step + 1) as WizardStep);
  }

  async function onSave() {
    if (!step1Valid) {
      setStep(1);
      return;
    }
    setSubmitting(true);
    const access = {
      enabled: form.enabled,
      sessionTtlSeconds: num(form.sessionTtlSeconds),
      rateLimitPerIp: num(form.rateLimitPerIp),
      rateLimitWindowSeconds: num(form.rateLimitWindowSeconds),
      chatMaxPerSession: num(form.chatMaxPerSession),
      turnstileEnabled: form.turnstileEnabled,
    };
    try {
      if (editing) {
        await updateCompletionEndpointAction(editing.slug, {
          name: form.name,
          completionModelId: form.completionModelId,
          // Full replace: "" ⇒ null clears (same-as-chat / deployment default).
          toolCompletionModelId: form.toolCompletionModelId || null,
          transcriptionModelId: form.transcriptionModelId || null,
          // Scope axes are omitted for a service-owned endpoint — the service
          // declares them, and the command rejects edits anyway.
          ...(ownerService
            ? {}
            : {
                collections: form.collectionIds,
                ...(form.capabilities.length > 0 ? { capabilities: form.capabilities } : {}),
              }),
          ...access,
        });
        toast.success(t("toast.updated"));
      } else {
        await createCompletionEndpointAction({
          slug: form.slug,
          name: form.name,
          completionModelId: form.completionModelId,
          ...(form.toolCompletionModelId
            ? { toolCompletionModelId: form.toolCompletionModelId }
            : {}),
          ...(form.transcriptionModelId ? { transcriptionModelId: form.transcriptionModelId } : {}),
          ...(form.collectionIds.length > 0 ? { collections: form.collectionIds } : {}),
          ...(form.capabilities.length > 0 ? { capabilities: form.capabilities } : {}),
          ...access,
        });
        toast.success(t("toast.created"));
      }
      close();
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toast.failed"));
      setSubmitting(false);
    }
  }

  const railSteps: WizardStepItem[] = [
    { value: 1, title: tw("steps.basics"), description: tw("steps.basicsDescription") },
    { value: 2, title: tw("steps.models"), description: tw("steps.modelsDescription") },
    { value: 3, title: tw("steps.knowledge"), description: tw("steps.knowledgeDescription") },
    { value: 4, title: tw("steps.review"), description: tw("steps.reviewDescription") },
  ];

  const knowledgeSummary =
    form.collectionIds.length === 0
      ? tw("allCollections")
      : t("form.collectionsSelected", { count: form.collectionIds.length });
  const abilitiesSummary =
    form.capabilities.length === 0
      ? tw("allCapabilities")
      : t("form.collectionsSelected", { count: form.capabilities.length });

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : close())}>
      <DialogContent className="flex h-[min(90vh,760px)] max-h-[90vh] flex-col overflow-hidden p-0 sm:max-w-3xl">
        <div className="grid min-h-0 flex-1 md:grid-cols-[240px_minmax(0,1fr)]">
          <aside className="bg-surface-2/55 border-border flex min-h-0 flex-col gap-5 border-b p-5 md:border-r md:border-b-0">
            <div className="grid gap-2 pr-8 md:pr-0">
              <div className="bg-background ring-border flex size-9 items-center justify-center rounded-lg ring-1">
                <MessagesSquare className="text-brand size-4" />
              </div>
              <div className="grid gap-1">
                <div className="font-heading text-base leading-tight font-medium">
                  {editing ? t("form.editTitle") : t("form.newTitle")}
                </div>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  {tw("sidebarDescription")}
                </p>
              </div>
            </div>

            <WizardRail
              steps={railSteps}
              current={step}
              maxNavigable={furthest}
              onStepSelect={(s) => setStep(s as WizardStep)}
            />

            <div className="border-border bg-background/70 mt-auto hidden rounded-lg border p-3 md:grid md:gap-2">
              <div className="text-muted-foreground font-mono text-[10px] tracking-wide uppercase">
                {tw("summaryLabel")}
              </div>
              <div className="grid min-w-0 gap-1.5">
                <div className="truncate text-sm font-medium">
                  {form.name.trim() || tw("summaryUnnamed")}
                </div>
                <div className="text-muted-foreground font-mono text-[11px]">
                  /{form.slug.trim() || "…"}
                </div>
                <div className="flex flex-wrap gap-1">
                  {/* Allow the badge to shrink + ellipsize: a long model name would
                      otherwise overflow the narrow summary rail (Badge is shrink-0
                      nowrap by default). */}
                  <Badge variant="soft" className="max-w-full min-w-0 shrink font-mono text-[10px]">
                    <span className="min-w-0 truncate">
                      {form.completionModelId
                        ? (models.find((m) => m.id === form.completionModelId)?.name ?? "—")
                        : "—"}
                    </span>
                  </Badge>
                  <Badge variant="soft" className="max-w-full min-w-0 shrink font-mono text-[10px]">
                    <span className="min-w-0 truncate">{knowledgeSummary}</span>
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
                    indicator={tw("stepIndicator", { current: 1, total: LAST_STEP })}
                  />
                  {ownerService ? (
                    <ServiceOwnerNotice
                      service={ownerService}
                      anchor="channels"
                      description={tw("serviceOwnedImpact", { service: ownerService.name })}
                    />
                  ) : (
                    <Callout variant="info" icon={<Info />} title={t("form.newTitle")}>
                      {tw("intro")}
                    </Callout>
                  )}
                  <div className="grid gap-2">
                    <Label htmlFor="ce-name">{t("form.name")}</Label>
                    <Input
                      id="ce-name"
                      autoFocus
                      value={form.name}
                      onChange={(e) => set("name", e.target.value)}
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="ce-slug">{t("form.slug")}</Label>
                    <Input
                      id="ce-slug"
                      value={form.slug}
                      onChange={(e) => set("slug", e.target.value)}
                      disabled={editing != null}
                    />
                    <p className="text-muted-foreground text-xs">{t("form.slugHelp")}</p>
                  </div>
                </div>
              ) : null}

              {step === 2 ? (
                <div className="grid gap-5">
                  <WizardStepHeader
                    title={tw("step2Title")}
                    description={tw("step2Description")}
                    indicator={tw("stepIndicator", { current: 2, total: LAST_STEP })}
                  />
                  <div className="grid gap-1.5">
                    <Label htmlFor="ce-model">{t("form.model")}</Label>
                    <Select
                      value={form.completionModelId}
                      onValueChange={(v) => v && set("completionModelId", v as string)}
                    >
                      <SelectTrigger id="ce-model" className="w-full">
                        <SelectValue>
                          {(v: unknown) => {
                            const m = models.find((x) => x.id === (v as string));
                            return m ? `${m.name} (${m.modelName})` : "";
                          }}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {models.map((m) => (
                          <SelectItem key={m.id} value={m.id}>
                            {m.name} ({m.modelName})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-muted-foreground text-xs">{tw("chatModelHelp")}</p>
                  </div>

                  {/* Tool + transcription are secondary endpoint config that default
                      sensibly — tuck them behind a disclosure so the Chat model is the
                      one prominent choice. Auto-open when editing an endpoint that
                      already overrides either one. */}
                  <Collapsible
                    className="rounded-lg border"
                    defaultOpen={Boolean(form.toolCompletionModelId || form.transcriptionModelId)}
                  >
                    <CollapsibleTrigger className="group flex w-full items-center gap-2 px-3 py-2.5 text-left text-[13px] font-medium">
                      <ChevronDown className="text-muted-foreground size-4 shrink-0 transition-transform group-aria-expanded:rotate-180" />
                      {tw("modelsAdvanced")}
                    </CollapsibleTrigger>
                    <CollapsibleContent className="border-t">
                      <div className="grid gap-4 p-3">
                        <div className="grid gap-1.5">
                          <Label htmlFor="ce-tool-model">{t("form.toolModel")}</Label>
                          <ModelSelect
                            id="ce-tool-model"
                            value={form.toolCompletionModelId}
                            options={models.map((m) => ({
                              id: m.id,
                              label: `${m.name} (${m.modelName})`,
                            }))}
                            placeholder={t("form.toolModelSameAsChat")}
                            clearLabel={t("form.toolModelSameAsChat")}
                            onChange={(id) => set("toolCompletionModelId", id)}
                          />
                          <p className="text-muted-foreground text-xs">{tw("toolModelHelp")}</p>
                        </div>
                        <div className="grid gap-1.5">
                          <Label htmlFor="ce-transcription-model">
                            {t("form.transcriptionModel")}
                          </Label>
                          <ModelSelect
                            id="ce-transcription-model"
                            value={form.transcriptionModelId}
                            options={transcriptionModels.map((m) => ({
                              id: m.id,
                              label: `${m.name} (${m.modelName})`,
                            }))}
                            placeholder={t("form.transcriptionModelDefault")}
                            clearLabel={t("form.transcriptionModelDefault")}
                            onChange={(id) => set("transcriptionModelId", id)}
                          />
                          <p className="text-muted-foreground text-xs">
                            {tw("transcriptionModelHelp")}
                          </p>
                        </div>
                      </div>
                    </CollapsibleContent>
                  </Collapsible>
                </div>
              ) : null}

              {step === 3 ? (
                <div className="grid gap-5">
                  <WizardStepHeader
                    title={tw("step3Title")}
                    description={tw("step3Description")}
                    indicator={tw("stepIndicator", { current: 3, total: LAST_STEP })}
                  />
                  {ownerService ? (
                    <ServiceOwnerNotice service={ownerService} anchor="knowledge" />
                  ) : (
                    <>
                      <Callout variant="info" icon={<Info />} title={t("knowledgeLabel")}>
                        {tw("knowledgeCeiling")}
                      </Callout>
                      <div className="grid gap-2">
                        <Label>{t("form.collections")}</Label>
                        <SelectableList
                          items={collections.map((c) => ({
                            id: c.id,
                            label: c.name,
                            sublabel: c.slug,
                          }))}
                          selected={new Set(form.collectionIds)}
                          onToggle={(id) =>
                            set(
                              "collectionIds",
                              form.collectionIds.includes(id)
                                ? form.collectionIds.filter((x) => x !== id)
                                : [...form.collectionIds, id],
                            )
                          }
                          searchPlaceholder={t("form.searchCollections")}
                          emptyText={t("form.noCollections")}
                          countLabel={(n) => t("form.collectionsSelected", { count: n })}
                        />
                        <p className="text-muted-foreground text-xs">{t("form.collectionsHelp")}</p>
                      </div>
                      <div className="grid gap-2">
                        <Label>{t("form.capabilities")}</Label>
                        <SelectableList
                          items={CAPABILITIES.filter((c) => !isExplicitOnlyCapability(c)).map(
                            (c) => ({
                              id: c,
                              label: t(`form.capability.${c}`),
                            }),
                          )}
                          selected={new Set(form.capabilities)}
                          onToggle={(id) =>
                            set(
                              "capabilities",
                              form.capabilities.includes(id as Capability)
                                ? form.capabilities.filter((x) => x !== id)
                                : [...form.capabilities, id as Capability],
                            )
                          }
                          searchPlaceholder=""
                          emptyText=""
                          monoSublabel={false}
                          searchThreshold={Number.POSITIVE_INFINITY}
                        />
                        <p className="text-muted-foreground text-xs">
                          {t("form.capabilitiesHelp")}
                        </p>
                      </div>
                    </>
                  )}
                </div>
              ) : null}

              {step === 4 ? (
                <div className="grid gap-5">
                  <WizardStepHeader
                    title={tw("step4Title")}
                    description={tw("step4Description")}
                    indicator={tw("stepIndicator", { current: 4, total: LAST_STEP })}
                  />
                  <div className="border-border bg-card grid gap-3 rounded-lg border p-4">
                    <WizardReviewRow label={t("form.name")} value={form.name.trim() || "—"} />
                    <WizardReviewRow label={t("form.slug")} value={`/${form.slug.trim() || "—"}`} />
                    <WizardReviewRow
                      label={t("form.model")}
                      value={modelLabel(form.completionModelId)}
                    />
                    <WizardReviewRow
                      label={t("form.toolModel")}
                      value={
                        form.toolCompletionModelId
                          ? modelLabel(form.toolCompletionModelId)
                          : t("form.toolModelSameAsChat")
                      }
                    />
                    <WizardReviewRow
                      label={t("form.transcriptionModel")}
                      value={
                        form.transcriptionModelId
                          ? (transcriptionModels.find((m) => m.id === form.transcriptionModelId)
                              ?.name ?? form.transcriptionModelId)
                          : t("form.transcriptionModelDefault")
                      }
                    />
                    <WizardReviewRow label={t("knowledgeLabel")} value={knowledgeSummary} />
                    <WizardReviewRow label={t("form.capabilities")} value={abilitiesSummary} />
                  </div>

                  <Collapsible className="rounded-lg border">
                    <CollapsibleTrigger className="group flex w-full items-center gap-2 px-3 py-2.5 text-left text-[13px] font-medium">
                      <ChevronDown className="text-muted-foreground size-4 shrink-0 transition-transform group-aria-expanded:rotate-180" />
                      {t("form.advanced")}
                    </CollapsibleTrigger>
                    <CollapsibleContent className="border-t">
                      <div className="grid gap-3 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <Label htmlFor="ce-enabled">{t("form.enabled")}</Label>
                          <Switch
                            id="ce-enabled"
                            checked={form.enabled}
                            onCheckedChange={(checked) => set("enabled", checked)}
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <NumField
                            id="ce-ttl"
                            label={t("form.sessionTtl")}
                            value={form.sessionTtlSeconds}
                            onChange={(v) => set("sessionTtlSeconds", v)}
                          />
                          <NumField
                            id="ce-ip"
                            label={t("form.rateLimitPerIp")}
                            value={form.rateLimitPerIp}
                            onChange={(v) => set("rateLimitPerIp", v)}
                          />
                          <NumField
                            id="ce-win"
                            label={t("form.rateWindow")}
                            value={form.rateLimitWindowSeconds}
                            onChange={(v) => set("rateLimitWindowSeconds", v)}
                          />
                          <NumField
                            id="ce-max"
                            label={t("form.chatMax")}
                            value={form.chatMaxPerSession}
                            onChange={(v) => set("chatMaxPerSession", v)}
                          />
                        </div>
                        <div className="grid gap-2">
                          <div className="flex items-center justify-between gap-2">
                            <Label htmlFor="ce-turnstile">{t("form.turnstileEnabled")}</Label>
                            <Switch
                              id="ce-turnstile"
                              checked={form.turnstileEnabled}
                              onCheckedChange={(checked) => set("turnstileEnabled", checked)}
                              disabled={!turnstileAvailable}
                            />
                          </div>
                          <p className="text-muted-foreground text-xs">
                            {turnstileAvailable
                              ? t("form.turnstileHelp")
                              : t("form.turnstileUnavailable")}
                          </p>
                        </div>
                      </div>
                    </CollapsibleContent>
                  </Collapsible>
                </div>
              ) : null}
            </div>

            <div className="bg-muted/50 border-border flex flex-col-reverse gap-2 border-t p-4 sm:flex-row sm:justify-between">
              <Button
                type="button"
                variant={step === 1 ? "link" : "ghost"}
                className={
                  step === 1
                    ? "text-muted-foreground hover:text-foreground no-underline hover:no-underline"
                    : undefined
                }
                onClick={() => (step === 1 ? close() : setStep((step - 1) as WizardStep))}
                disabled={submitting}
              >
                {step === 1 ? tCommon("cancel") : tw("back")}
              </Button>
              {step === LAST_STEP ? (
                <Button type="button" onClick={onSave} disabled={submitting || !step1Valid}>
                  {submitting ? t("form.saving") : editing ? t("form.save") : t("form.add")}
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
  );
}

function NumField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="grid gap-1">
      <Label htmlFor={id} className="text-[12px]">
        {label}
      </Label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
