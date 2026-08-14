"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { KeyRound, TriangleAlert } from "lucide-react";

import { Link, useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyRow } from "@/components/ui/copy-row";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { createApiKeyAction } from "@/app/actions/api-keys";
import { provisionGrantToTargetAction } from "@/app/actions/provisioning";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import type { ApiKeySurface } from "@/lib/auth/surfaces";
import { ScopeFields, SurfacesField, type CollectionOption } from "./scope-fields";
import { ProvisionTargetFields, type ProvisionTarget } from "./provision-target-fields";
import { WizardRail, WizardReviewRow, WizardStepHeader, type WizardStepItem } from "./wizard";

type WizardStep = 1 | 2 | 3 | 4;

export function NewApiKeyDialog({
  collections,
  initialOpen = false,
  initialCollectionIds,
  initialName,
  initialCapabilities,
  onCreated,
  triggerLabel,
  triggerSize,
  triggerVariant,
  open: controlledOpen,
  onOpenChange,
  renderTrigger = true,
}: {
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
   * it calls this with the new grant id and skips the bearer reveal, because the
   * host uses the grant server-side and never needs the cleartext. Leave unset
   * for the standalone flow, where the reveal is the only place the key exists.
   */
  onCreated?: (id: string) => void;
  triggerLabel?: string;
  triggerSize?: "sm" | "default";
  triggerVariant?: React.ComponentProps<typeof Button>["variant"];
  /**
   * Controlled open state. When provided, the parent owns the dialog (used by
   * the split-button launcher so both the main button and the "Tom åtkomst"
   * menu item open the same wizard). Leave unset for the self-managed default.
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Render the built-in trigger button. Set false when the parent owns it. */
  renderTrigger?: boolean;
}) {
  const t = useTranslations("ApiKeys");
  const tw = useTranslations("ApiKeys.wizard");
  const tCommon = useTranslations("Common");
  const router = useRouter();

  const [internalOpen, setInternalOpen] = useState(initialOpen);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = (next: boolean) => {
    if (!isControlled) setInternalOpen(next);
    onOpenChange?.(next);
  };
  const [step, setStep] = useState<WizardStep>(1);
  const [name, setName] = useState(initialName ?? "");
  const [surfaces, setSurfaces] = useState<Set<ApiKeySurface>>(() => new Set(["mcp", "rest"]));
  const [selectedCollections, setSelectedCollections] = useState<Set<string>>(
    () => new Set(initialCollectionIds ?? []),
  );
  const [selectedCapabilities, setSelectedCapabilities] = useState<Set<Capability>>(
    () => new Set(initialCapabilities ?? []),
  );
  const [provisionTarget, setProvisionTarget] = useState<ProvisionTarget | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // The one-time bearer, held for the reveal that follows a bare create. A
  // grant has no page of its own, so this dialog is the ONLY place the
  // cleartext is ever shown — losing it here means rotating to get a new one.
  const [revealed, setRevealed] = useState<string | null>(null);
  const [revealAcknowledged, setRevealAcknowledged] = useState(false);
  // An unrestricted ceiling (no collections selected) is a deliberate,
  // separately confirmed choice — and such a grant can never become a service
  // channel (the attach command rejects it).
  const [unrestrictedConfirmed, setUnrestrictedConfirmed] = useState(false);

  // The optional "Provision to integration" step is only offered in the standalone
  // flow (navigates to the grant page); embedded hosts (`onCreated`) keep 3 steps.
  const provisionStepEnabled = !onCreated;
  const lastStep: WizardStep = provisionStepEnabled ? 4 : 3;
  const totalSteps = lastStep;

  function reset() {
    setStep(1);
    setName(initialName ?? "");
    setSurfaces(new Set(["mcp", "rest"]));
    setSelectedCollections(new Set(initialCollectionIds ?? []));
    setSelectedCapabilities(new Set(initialCapabilities ?? []));
    setProvisionTarget(null);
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

  // Whether the current collection scope (empty = all) reaches tabular data
  // (ready or on its way in). With the default empty capability set ("Alla
  // funktioner" — Dataset included), the summary + review say so explicitly
  // instead of leaving the operator to guess whether datasets are covered.
  const scopedForTabular =
    selectedCollections.size === 0
      ? collections
      : collections.filter((c) => selectedCollections.has(c.id));
  const tabularInScope = scopedForTabular.some((c) => c.tabularState !== undefined);
  const allCapabilitiesLabel = tabularInScope
    ? tw("allCapabilitiesInclDataset")
    : tw("allCapabilities");

  async function onCreate() {
    if (!step1Valid) {
      setStep(1);
      return;
    }
    setSubmitting(true);
    const cols = selectedCollections.size > 0 ? [...selectedCollections] : undefined;
    const caps = selectedCapabilities.size > 0 ? [...selectedCapabilities] : undefined;
    try {
      const created = await createApiKeyAction({
        name: name.trim(),
        surfaces: [...surfaces],
        collections: cols,
        capabilities: caps,
      });
      // Optional provisioning: bind the new grant to the chosen model. The grant's
      // token is rotated into the model, so the one-time bearer is NOT revealed
      // (it's consumed). A provision failure keeps the created grant — the
      // operator finishes on the grant page and can retry there.
      if (provisionStepEnabled && provisionTarget) {
        try {
          await provisionGrantToTargetAction({ apiKeyId: created.id, target: provisionTarget });
          toast.success(t("provision.toast.provisioned"));
        } catch (err) {
          toast.error(err instanceof Error ? err.message : t("provision.errors.provisionFailed"));
        }
        close();
        router.refresh();
        return;
      }
      toast.success(t("toast.created"));
      close();
      // An embedded host (the eval "New grant" flow) drives its own next step
      // and needs no bearer — the grant is used server-side. A bare create is
      // the operator minting a credential to install somewhere, so the show-once
      // cleartext is revealed here or it is gone.
      if (onCreated) onCreated(created.id);
      else setRevealed(created.cleartext);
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
    } else if (step === 3 && provisionStepEnabled) {
      setStep(4);
    }
  }

  const railSteps: WizardStepItem[] = [
    { value: 1, title: tw("steps.basics"), description: tw("steps.basicsDescription") },
    { value: 2, title: tw("steps.scope"), description: tw("steps.scopeDescription") },
    { value: 3, title: tw("steps.review"), description: tw("steps.reviewDescription") },
    ...(provisionStepEnabled
      ? [
          {
            value: 4,
            title: t("provision.step.title"),
            description: t("provision.step.description"),
          },
        ]
      : []),
  ];

  return (
    <>
      {renderTrigger ? (
        <Button
          type="button"
          onClick={() => setOpen(true)}
          size={triggerSize}
          variant={triggerVariant}
        >
          {triggerLabel ?? t("page.newButton")}
        </Button>
      ) : null}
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
                  {/* Token-format hint (a literal format token, not translatable). */}
                  <div className="text-muted-foreground font-mono text-[11px]">
                    lad_sk_••••••••••••
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {[...surfaces].map((s) => (
                      <Badge key={s} variant="soft" className="font-mono text-[10px]">
                        {t(`list.surface.${s}`)}
                      </Badge>
                    ))}
                    <Badge variant="soft" className="font-mono text-[10px]">
                      {selectedCapabilities.size === 0
                        ? allCapabilitiesLabel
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
                      indicator={tw("stepIndicator", { current: 1, total: totalSteps })}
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

                    <SurfacesField surfaces={surfaces} onChange={setSurfaces} variant="cards" />
                  </div>
                ) : null}

                {step === 2 ? (
                  <div className="grid gap-5">
                    <WizardStepHeader
                      title={tw("step2Title")}
                      description={tw("step2Description")}
                      indicator={tw("stepIndicator", { current: 2, total: totalSteps })}
                    />
                    <ScopeFields
                      collections={collections}
                      selectedCollections={selectedCollections}
                      onToggleCollection={toggleCollection}
                      selectedCapabilities={selectedCapabilities}
                      onToggleCapability={toggleCapability}
                    />
                  </div>
                ) : null}

                {step === 3 ? (
                  <div className="grid gap-5">
                    <WizardStepHeader
                      title={tw("step3Title")}
                      description={tw("step3Description")}
                      indicator={tw("stepIndicator", { current: 3, total: totalSteps })}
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
                            ? allCapabilitiesLabel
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
                    </div>
                    {selectedCollections.size === 0 ? (
                      <div className="border-warning/40 bg-warning-muted/50 grid gap-2.5 rounded-lg border px-4 py-3">
                        <p className="text-[12.5px] leading-relaxed">
                          <TriangleAlert
                            className="text-warning mr-1.5 inline size-3.5 align-[-2px]"
                            aria-hidden
                          />
                          {tw("unrestrictedWarning")}
                        </p>
                        <label className="flex items-start gap-2.5 text-[12.5px] leading-relaxed">
                          <Checkbox
                            checked={unrestrictedConfirmed}
                            onCheckedChange={(v) => setUnrestrictedConfirmed(v === true)}
                            className="mt-0.5"
                          />
                          {tw("unrestrictedConfirm")}
                        </label>
                      </div>
                    ) : null}
                    <p className="text-muted-foreground text-[12px] leading-snug">
                      {tw("reviewNextHint")}
                    </p>
                  </div>
                ) : null}

                {step === 4 ? (
                  <div className="grid gap-5">
                    <WizardStepHeader
                      title={t("provision.step.title")}
                      description={t("provision.step.description")}
                      indicator={tw("stepIndicator", { current: 4, total: totalSteps })}
                    />
                    <p className="text-muted-foreground text-[13px] leading-snug">
                      {t("provision.stepOptionalHint")}
                    </p>
                    <ProvisionTargetFields onChange={setProvisionTarget} />
                  </div>
                ) : null}
              </div>

              <div className="bg-muted/50 border-border flex flex-col-reverse gap-2 border-t p-4 sm:flex-row sm:justify-between">
                <Button
                  type="button"
                  // Step 1 has nowhere to go back to: "Avbryt" reads as a quiet
                  // text link, not a ghost button (design `.linkbtn`).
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
                {step === lastStep ? (
                  <Button
                    type="button"
                    onClick={onCreate}
                    disabled={
                      submitting ||
                      !step1Valid ||
                      (selectedCollections.size === 0 && !unrestrictedConfirmed)
                    }
                  >
                    {submitting
                      ? t("newDialog.creating")
                      : provisionStepEnabled && provisionTarget
                        ? t("provision.createAndProvision")
                        : t("newDialog.create")}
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

      {/*
        The show-once reveal. Same discipline as the service publish reveal:
        no Esc, no backdrop dismissal, no close button, and the operator has to
        state they saved the key before it lets go — because the cleartext
        exists here and nowhere else.
      */}
      <Dialog open={revealed !== null} disablePointerDismissal>
        <DialogContent className="sm:max-w-lg" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t("reveal.title")}</DialogTitle>
            <DialogDescription>{t("reveal.lede")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            <CopyRow
              label={t("reveal.keyLabel")}
              value={revealed}
              copyAria={t("reveal.copyAria")}
            />
            <p className="text-warning text-[12px] leading-relaxed">{t("reveal.shownOnce")}</p>
            <p className="text-muted-foreground text-[12px] leading-relaxed">
              {t.rich("reveal.manageHint", {
                link: (chunks) => (
                  <Link href="/services/matrix" className="underline underline-offset-2">
                    {chunks}
                  </Link>
                ),
              })}
            </p>
            <label className="flex items-start gap-2.5 text-[12px] leading-relaxed">
              <Checkbox
                checked={revealAcknowledged}
                onCheckedChange={(checked) => setRevealAcknowledged(checked === true)}
                className="mt-0.5"
              />
              {t("reveal.acknowledge")}
            </label>
          </div>
          <DialogFooter>
            <Button
              disabled={!revealAcknowledged}
              onClick={() => {
                setRevealed(null);
                setRevealAcknowledged(false);
                router.refresh();
              }}
            >
              {t("reveal.done")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
