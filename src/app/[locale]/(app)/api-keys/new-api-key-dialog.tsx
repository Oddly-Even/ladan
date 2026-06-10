"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { ChevronRight, KeyRound } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { createApiKeyAction } from "@/app/actions/api-keys";
import { stashBearer } from "./_components/bearer-handoff";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import { ScopeFields, type CollectionOption, type ToolExposure } from "./_components/scope-fields";
import { SelectableList, type SelectableItem } from "@/components/ui/selectable-list";
import {
  WizardRail,
  WizardReviewRow,
  WizardStepHeader,
  type WizardStepItem,
} from "../_components/wizard";

type ServerOption = { id: string; slug: string; name: string };
type WizardStep = 1 | 2 | 3;
const TOTAL_STEPS = 3;

export function NewApiKeyDialog({
  servers,
  collections,
  initialOpen = false,
  initialCollectionIds,
  initialName,
  initialCapabilities,
  onCreated,
  triggerLabel,
  triggerSize,
  triggerVariant,
}: {
  servers: ServerOption[];
  collections: CollectionOption[];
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
  const [scopeKind, setScopeKind] = useState<"all" | "restricted">("all");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [selectedServers, setSelectedServers] = useState<Set<string>>(new Set());
  const [selectedCollections, setSelectedCollections] = useState<Set<string>>(
    () => new Set(initialCollectionIds ?? []),
  );
  const [selectedCapabilities, setSelectedCapabilities] = useState<Set<Capability>>(
    () => new Set(initialCapabilities ?? []),
  );
  const [toolExposure, setToolExposure] = useState<ToolExposure>("flat");
  const [apiAccess, setApiAccess] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  function reset() {
    setStep(1);
    setName(initialName ?? "");
    setScopeKind("all");
    setAdvancedOpen(false);
    setSelectedServers(new Set());
    setSelectedCollections(new Set(initialCollectionIds ?? []));
    setSelectedCapabilities(new Set(initialCapabilities ?? []));
    setToolExposure("flat");
    setApiAccess(true);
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
  const toggleServer = toggle(setSelectedServers);
  const toggleCollection = toggle(setSelectedCollections);
  const toggleCapability = toggle(setSelectedCapabilities);

  const step1Valid = name.trim().length > 0 && (scopeKind === "all" || selectedServers.size > 0);

  async function onCreate() {
    if (!step1Valid) {
      setStep(1);
      return;
    }
    setSubmitting(true);
    const cols = selectedCollections.size > 0 ? [...selectedCollections] : undefined;
    const caps = selectedCapabilities.size > 0 ? [...selectedCapabilities] : undefined;
    try {
      const created =
        scopeKind === "restricted"
          ? await createApiKeyAction({
              name: name.trim(),
              scopeKind: "restricted",
              mcpServerIds: [...selectedServers],
              apiAccess,
              collections: cols,
              capabilities: caps,
              toolExposure,
            })
          : await createApiKeyAction({
              name: name.trim(),
              scopeKind: "all",
              apiAccess,
              collections: cols,
              capabilities: caps,
              toolExposure,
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

  const serverItems: SelectableItem[] = servers.map((s) => ({
    id: s.id,
    label: s.name,
    sublabel: s.slug,
  }));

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
                    <Badge variant="soft" className="font-mono text-[10px]">
                      {scopeKind === "all"
                        ? t("list.scopeAll")
                        : t("list.scopeRestrictedCount", { count: selectedServers.size })}
                    </Badge>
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

                    <label className="flex items-start gap-2 text-sm">
                      <Checkbox
                        checked={apiAccess}
                        onCheckedChange={(checked) => setApiAccess(!!checked)}
                        className="mt-0.5"
                      />
                      <div className="grid gap-0.5">
                        <span className="font-medium">{t("newDialog.apiAccessLabel")}</span>
                        <span className="text-muted-foreground text-[11px]">
                          {t("newDialog.apiAccessHelp")}
                        </span>
                      </div>
                    </label>

                    {/* The endpoint (server) axis is a power-user lockdown: by
                        default a grant reaches all endpoints and the concrete URL
                        is derived from the collections picked in step 2. Tuck it
                        behind Advanced so the common path is name → knowledge →
                        abilities, not "pick a server URL". */}
                    <Collapsible
                      open={advancedOpen}
                      onOpenChange={setAdvancedOpen}
                      className="border-border-subtle rounded-lg border"
                    >
                      <CollapsibleTrigger
                        render={
                          <button
                            type="button"
                            className="group hover:bg-muted/40 flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left"
                          >
                            <ChevronRight
                              className="text-muted-foreground size-4 shrink-0 transition-transform group-data-[panel-open]:rotate-90"
                              aria-hidden
                            />
                            <span className="flex-1 text-sm font-medium">{tw("advanced")}</span>
                            <Badge variant="soft" className="font-mono text-[10px]">
                              {scopeKind === "all"
                                ? t("list.scopeAll")
                                : t("list.scopeRestrictedCount", { count: selectedServers.size })}
                            </Badge>
                          </button>
                        }
                      />
                      <CollapsibleContent>
                        <div className="border-border-subtle grid gap-2 border-t p-3">
                          <Label>{t("newDialog.scopeLabel")}</Label>
                          <p className="text-muted-foreground text-[11px]">{tw("advancedHint")}</p>
                          <RadioGroup
                            value={scopeKind}
                            onValueChange={(v) => setScopeKind(v as "all" | "restricted")}
                          >
                            <RadioGroupCard
                              value="all"
                              title={t("newDialog.scopeAll")}
                              description={t("newDialog.scopeAllHelp")}
                            />
                            <RadioGroupCard
                              value="restricted"
                              title={t("newDialog.scopeRestricted")}
                              description={t("newDialog.scopeRestrictedHelp")}
                            />
                          </RadioGroup>
                          {scopeKind === "restricted" ? (
                            <SelectableList
                              items={serverItems}
                              selected={selectedServers}
                              onToggle={toggleServer}
                              searchPlaceholder={tw("serverSearchPlaceholder")}
                              emptyText={t("newDialog.noServersAvailable")}
                              noMatchText={tw("noServerMatch")}
                              countLabel={(n) => tw("serversSelected", { count: n })}
                            />
                          ) : null}
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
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
                        label={tw("reviewServerScope")}
                        value={
                          scopeKind === "all"
                            ? t("list.scopeAll")
                            : t("list.scopeRestrictedCount", { count: selectedServers.size })
                        }
                      />
                      <WizardReviewRow
                        label={t("newDialog.apiAccessLabel")}
                        value={apiAccess ? tw("valueYes") : tw("valueNo")}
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
