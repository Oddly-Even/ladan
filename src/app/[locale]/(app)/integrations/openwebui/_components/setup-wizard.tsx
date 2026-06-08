"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Check, ChevronRight, Loader2, PlugZap, TriangleAlert } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SelectableList, type SelectableItem } from "@/components/ui/selectable-list";
import { cn } from "@/lib/utils";
import {
  createOpenWebUiConnectionAction,
  listOpenWebUiBaseModelsForCredentialsAction,
  pairOpenWebUiConnectionAction,
  testOpenWebUiConnectionAction,
} from "@/app/actions/openwebui";
import { createServerFromTemplateAction } from "@/app/actions/mcp-templates";
import { ExtrasFields, useBaseModels } from "./extras-fields";
import { slugify } from "./connect-server-button";

type PairableServer = { id: string; name: string; slug: string };
type WizardStep = 1 | 2 | 3;
const TOTAL_STEPS = 3;

type TestState =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "ok" }
  | { kind: "fail"; reason: "unauthorized" | "unreachable" | "error" };

/**
 * Guided onboarding for a new OpenWebUI connection: collect + live-test the
 * connection, choose what Ladan sets up in OpenWebUI (expose endpoints + extras,
 * optional model-admin endpoint), then run the existing create → endpoint → pair
 * actions in sequence on Finish. Ongoing reconfiguration stays on the per-card
 * controls; this is the new-connection path only. Mirrors the api-key wizard.
 */
export function SetupWizard({ pairableServers }: { pairableServers: PairableServer[] }) {
  const tw = useTranslations("OpenWebUI.wizard");
  const tc = useTranslations("OpenWebUI.connection");
  const tp = useTranslations("OpenWebUI.pair");
  const tCommon = useTranslations("Common");
  const router = useRouter();

  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<WizardStep>(1);

  // Step 1 — connection
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [adminToken, setAdminToken] = useState("");
  const [test, setTest] = useState<TestState>({ kind: "idle" });

  // Step 2 — setup
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [provisionPrompts, setProvisionPrompts] = useState(true);
  const [provisionAssistant, setProvisionAssistant] = useState(false);
  const [baseModelId, setBaseModelId] = useState("");
  const [provisionBanner, setProvisionBanner] = useState(false);
  const [modelAdmin, setModelAdmin] = useState(false);
  const [modelAdminOpen, setModelAdminOpen] = useState(false);
  const [endpointName, setEndpointName] = useState("");
  const [endpointSlug, setEndpointSlug] = useState("");

  const [submitting, setSubmitting] = useState(false);

  // Base models load from cleartext creds — the connection isn't stored yet.
  const {
    baseModels,
    loadingModels,
    ensure: ensureBaseModels,
    reset: resetBaseModels,
  } = useBaseModels(
    () => listOpenWebUiBaseModelsForCredentialsAction({ baseUrl, adminToken }),
    tp("baseModelLoadFailed"),
  );

  function reset() {
    setStep(1);
    setLabel("");
    setBaseUrl("");
    setAdminToken("");
    setTest({ kind: "idle" });
    setSelected(new Set());
    setProvisionPrompts(true);
    setProvisionAssistant(false);
    setBaseModelId("");
    setProvisionBanner(false);
    setModelAdmin(false);
    setModelAdminOpen(false);
    setEndpointName("");
    setEndpointSlug("");
    setSubmitting(false);
    resetBaseModels();
  }

  function close() {
    setOpen(false);
    setTimeout(reset, 200);
  }

  // Editing creds invalidates a prior test result and any cached base models.
  function onBaseUrlChange(v: string) {
    setBaseUrl(v);
    setTest({ kind: "idle" });
    resetBaseModels();
  }
  function onAdminTokenChange(v: string) {
    setAdminToken(v);
    setTest({ kind: "idle" });
    resetBaseModels();
  }

  function toggleServer(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function onToggleAssistant(on: boolean) {
    setProvisionAssistant(on);
    if (on) void ensureBaseModels();
  }

  function onToggleModelAdmin(on: boolean) {
    setModelAdmin(on);
    setModelAdminOpen(on);
    // Seed name/slug from the connection label the first time it's enabled.
    if (on && !endpointName && label.trim()) {
      setEndpointName(`OpenWebUI – ${label.trim()}`);
      setEndpointSlug(slugify(label.trim()));
    }
  }

  async function onTest() {
    if (!baseUrl.trim() || !adminToken.trim()) return;
    setTest({ kind: "testing" });
    try {
      const res = await testOpenWebUiConnectionAction({ baseUrl, adminToken });
      setTest(res.ok ? { kind: "ok" } : { kind: "fail", reason: res.reason });
    } catch {
      setTest({ kind: "fail", reason: "error" });
    }
  }

  const step1Valid =
    label.trim().length > 0 && baseUrl.trim().length > 0 && adminToken.trim().length > 0;
  const assistantNeedsBaseModel = provisionAssistant && !baseModelId;
  const modelAdminInvalid = modelAdmin && (!endpointName.trim() || !endpointSlug.trim());
  const finishDisabled = submitting || !step1Valid || assistantNeedsBaseModel || modelAdminInvalid;

  function goNext() {
    if (step === 1 && step1Valid) setStep(2);
    else if (step === 2) setStep(3);
  }

  async function onFinish() {
    if (finishDisabled) return;
    setSubmitting(true);

    // 1. Create the connection (hard gate — keep the wizard open on failure).
    let connectionId: string;
    try {
      const created = await createOpenWebUiConnectionAction({ label, baseUrl, adminToken });
      connectionId = created.id;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tc("toastFailed"));
      setSubmitting(false);
      return;
    }

    // 2 + 3. Best-effort endpoint + pairing — the connection already exists, so a
    // failure here surfaces as a warning and the new card lets the user retry.
    const warnings: string[] = [];

    if (modelAdmin) {
      try {
        await createServerFromTemplateAction({
          slug: endpointSlug.trim(),
          name: endpointName.trim(),
          templateId: "openwebui-models",
          parameterValues: { connection_id: connectionId },
          auth: { mode: "api_key" },
        });
      } catch (err) {
        warnings.push(err instanceof Error ? err.message : tw("endpointFailed"));
      }
    }

    if (selected.size > 0) {
      try {
        const res = await pairOpenWebUiConnectionAction(connectionId, {
          exposedServerIds: [...selected],
          provisionPrompts,
          ...(provisionAssistant && baseModelId ? { assistantBaseModelId: baseModelId } : {}),
          provisionBanner,
        });
        if (res.unreachableToolServers.length > 0) warnings.push(tp("unreachableHelp"));
        if (res.assistantFailed) warnings.push(tp("assistantFailedHelp"));
      } catch (err) {
        warnings.push(err instanceof Error ? err.message : tp("toastFailed"));
      }
    }

    if (warnings.length > 0) {
      toast.warning(tw("toastDoneWarn"), { description: warnings.join(" "), duration: 12_000 });
    } else {
      toast.success(tw("toastDone"));
    }
    close();
    router.refresh();
  }

  const serverItems: SelectableItem[] = pairableServers.map((s) => ({
    id: s.id,
    label: s.name,
    sublabel: `/mcp/${s.slug}`,
  }));

  return (
    <>
      <Button onClick={() => setOpen(true)}>{tc("newButton")}</Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="flex h-[min(90vh,760px)] max-h-[90vh] flex-col overflow-hidden p-0 sm:max-w-3xl">
          <div className="grid min-h-0 flex-1 md:grid-cols-[240px_minmax(0,1fr)]">
            <aside className="bg-surface-2/55 border-border flex min-h-0 flex-col gap-5 border-b p-5 md:border-r md:border-b-0">
              <div className="grid gap-2 pr-8 md:pr-0">
                <div className="bg-background ring-border flex size-9 items-center justify-center rounded-lg ring-1">
                  <PlugZap className="text-brand size-4" strokeWidth={1.5} />
                </div>
                <div className="grid gap-1">
                  <div className="font-heading text-base leading-tight font-medium">
                    {tw("title")}
                  </div>
                  <p className="text-muted-foreground text-xs leading-relaxed">
                    {tw("sidebarDescription")}
                  </p>
                </div>
              </div>
              <WizardRail step={step} onStepSelect={setStep} />
            </aside>

            <div className="grid min-h-0 grid-rows-[1fr_auto]">
              <div className="min-h-0 overflow-y-auto px-5 py-5 md:px-7 md:py-6">
                {step === 1 ? (
                  <div className="grid gap-5">
                    <StepHeader
                      title={tw("step1Title")}
                      description={tw("step1Description")}
                      current={1}
                    />
                    <div className="grid gap-2">
                      <Label htmlFor="wiz-label">{tc("labelLabel")}</Label>
                      <Input
                        id="wiz-label"
                        autoFocus
                        placeholder={tc("labelPlaceholder")}
                        value={label}
                        onChange={(e) => setLabel(e.target.value)}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="wiz-base-url">{tc("baseUrlLabel")}</Label>
                      <Input
                        id="wiz-base-url"
                        type="url"
                        placeholder={tc("baseUrlPlaceholder")}
                        value={baseUrl}
                        onChange={(e) => onBaseUrlChange(e.target.value)}
                      />
                      <p className="text-muted-foreground text-xs">{tc("baseUrlHelp")}</p>
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="wiz-token">{tc("tokenLabel")}</Label>
                      <Input
                        id="wiz-token"
                        type="password"
                        autoComplete="off"
                        value={adminToken}
                        onChange={(e) => onAdminTokenChange(e.target.value)}
                      />
                      <p className="text-muted-foreground text-xs">{tc("tokenHelp")}</p>
                    </div>
                    <div className="flex items-center gap-3">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={onTest}
                        disabled={!baseUrl.trim() || !adminToken.trim() || test.kind === "testing"}
                      >
                        {test.kind === "testing" ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : null}
                        {tw("testButton")}
                      </Button>
                      <TestResult test={test} tw={tw} />
                    </div>
                  </div>
                ) : null}

                {step === 2 ? (
                  <div className="grid gap-5">
                    <StepHeader
                      title={tw("step2Title")}
                      description={tw("step2Description")}
                      current={2}
                    />
                    <div className="grid gap-2">
                      <Label>{tp("serversLabel")}</Label>
                      <SelectableList
                        items={serverItems}
                        selected={selected}
                        onToggle={toggleServer}
                        searchPlaceholder={tw("serverSearchPlaceholder")}
                        emptyText={tw("noPairableHint")}
                        countLabel={(n) => tw("serversSelected", { count: n })}
                      />
                      <p className="text-muted-foreground text-xs">{tp("serversHelp")}</p>
                    </div>
                    <ExtrasFields
                      t={tp}
                      prompts={provisionPrompts}
                      onPromptsChange={setProvisionPrompts}
                      assistant={provisionAssistant}
                      onAssistantToggle={onToggleAssistant}
                      baseModelId={baseModelId}
                      onBaseModelChange={setBaseModelId}
                      baseModels={baseModels}
                      loadingModels={loadingModels}
                      banner={provisionBanner}
                      onBannerChange={setProvisionBanner}
                    />
                    <Collapsible
                      open={modelAdminOpen}
                      onOpenChange={setModelAdminOpen}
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
                            <span className="flex-1 text-sm font-medium">
                              {tw("modelAdminAdvanced")}
                            </span>
                            {modelAdmin ? (
                              <Badge variant="soft" className="font-mono text-[10px]">
                                {tw("modelAdminOn")}
                              </Badge>
                            ) : null}
                          </button>
                        }
                      />
                      <CollapsibleContent>
                        <div className="border-border-subtle grid gap-3 border-t p-3">
                          <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
                            <Checkbox
                              checked={modelAdmin}
                              onCheckedChange={(c) => onToggleModelAdmin(c === true)}
                            />
                            <span>
                              <span className="font-medium">{tw("modelAdminLabel")}</span>
                              <span className="text-muted-foreground block text-xs">
                                {tw("modelAdminHelp")}
                              </span>
                            </span>
                          </label>
                          {modelAdmin ? (
                            <div className="grid gap-3 pl-7">
                              <div className="grid gap-2">
                                <Label htmlFor="wiz-endpoint-name">{tw("endpointNameLabel")}</Label>
                                <Input
                                  id="wiz-endpoint-name"
                                  value={endpointName}
                                  onChange={(e) => setEndpointName(e.target.value)}
                                />
                              </div>
                              <div className="grid gap-2">
                                <Label htmlFor="wiz-endpoint-slug">{tw("endpointSlugLabel")}</Label>
                                <Input
                                  id="wiz-endpoint-slug"
                                  value={endpointSlug}
                                  onChange={(e) => setEndpointSlug(e.target.value)}
                                />
                              </div>
                            </div>
                          ) : null}
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                  </div>
                ) : null}

                {step === 3 ? (
                  <div className="grid gap-5">
                    <StepHeader
                      title={tw("step3Title")}
                      description={tw("step3Description")}
                      current={3}
                    />
                    <div className="border-border bg-card grid gap-3 rounded-lg border p-4">
                      <ReviewRow label={tc("labelLabel")} value={label.trim() || "—"} />
                      <ReviewRow label={tc("baseUrlLabel")} value={baseUrl.trim() || "—"} />
                      <ReviewRow
                        label={tw("reviewExposed")}
                        value={tw("serversSelected", { count: selected.size })}
                      />
                      <ReviewRow
                        label={tp("promptsLabel")}
                        value={provisionPrompts ? tw("valueYes") : tw("valueNo")}
                      />
                      <ReviewRow
                        label={tp("assistantLabel")}
                        value={provisionAssistant ? tw("valueYes") : tw("valueNo")}
                      />
                      <ReviewRow
                        label={tp("bannerLabel")}
                        value={provisionBanner ? tw("valueYes") : tw("valueNo")}
                      />
                      <ReviewRow
                        label={tw("reviewModelAdmin")}
                        value={modelAdmin ? `/mcp/${endpointSlug.trim()}` : tw("valueNo")}
                      />
                    </div>
                    <p className="text-muted-foreground text-[12px] leading-snug">
                      {tw("reviewHint")}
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
                  <Button type="button" onClick={onFinish} disabled={finishDisabled}>
                    {submitting ? tw("finishing") : tw("finish")}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    onClick={goNext}
                    disabled={
                      step === 1 ? !step1Valid : assistantNeedsBaseModel || modelAdminInvalid
                    }
                  >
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

function TestResult({ test, tw }: { test: TestState; tw: (key: string) => string }) {
  if (test.kind === "ok") {
    return (
      <span className="text-success flex items-center gap-1.5 text-[12px] font-medium">
        <Check className="size-4" /> {tw("testOk")}
      </span>
    );
  }
  if (test.kind === "fail") {
    const key =
      test.reason === "unauthorized"
        ? "testUnauthorized"
        : test.reason === "unreachable"
          ? "testUnreachable"
          : "testError";
    return (
      <span className="text-destructive flex items-center gap-1.5 text-[12px] font-medium">
        <TriangleAlert className="size-4" /> {tw(key)}
      </span>
    );
  }
  return null;
}

function StepHeader({
  title,
  description,
  current,
}: {
  title: string;
  description: string;
  current: number;
}) {
  const tw = useTranslations("OpenWebUI.wizard");
  return (
    <DialogHeader className="pr-8 md:pr-0">
      <div className="flex items-center justify-between gap-3">
        <DialogTitle className="leading-tight">{title}</DialogTitle>
        <span className="text-muted-foreground font-mono text-[10px] tracking-wide whitespace-nowrap uppercase">
          {tw("stepIndicator", { current, total: TOTAL_STEPS })}
        </span>
      </div>
      <DialogDescription>{description}</DialogDescription>
    </DialogHeader>
  );
}

function WizardRail({
  step,
  onStepSelect,
}: {
  step: WizardStep;
  onStepSelect: (step: WizardStep) => void;
}) {
  const tw = useTranslations("OpenWebUI.wizard.steps");
  const items: Array<{ value: WizardStep; title: string; description: string }> = [
    { value: 1, title: tw("connection"), description: tw("connectionDescription") },
    { value: 2, title: tw("setup"), description: tw("setupDescription") },
    { value: 3, title: tw("review"), description: tw("reviewDescription") },
  ];
  return (
    <ol className="grid gap-2">
      {items.map((item) => {
        const isActive = item.value === step;
        const isComplete = item.value < step;
        const content = (
          <>
            <span
              className={cn(
                "mt-0.5 flex size-6 items-center justify-center rounded-full border text-[11px] font-medium",
                isComplete
                  ? "border-brand bg-brand text-brand-foreground"
                  : isActive
                    ? "border-brand text-brand"
                    : "border-border-strong text-muted-foreground",
              )}
            >
              {isComplete ? <Check className="size-3.5" strokeWidth={3} /> : item.value}
            </span>
            <span className="grid min-w-0 gap-0.5">
              <span className="text-sm font-medium">{item.title}</span>
              <span className="text-muted-foreground text-[11px] leading-snug">
                {item.description}
              </span>
            </span>
          </>
        );
        return (
          <li
            key={item.value}
            className={cn("rounded-lg", isActive && "bg-background ring-border ring-1")}
          >
            {isComplete ? (
              <button
                type="button"
                onClick={() => onStepSelect(item.value)}
                className="hover:bg-background/70 focus-visible:ring-brand-ring grid w-full grid-cols-[auto_1fr] gap-3 rounded-lg px-2 py-2 text-left transition-colors focus-visible:ring-[3px] focus-visible:outline-none"
              >
                {content}
              </button>
            ) : (
              <div
                className="grid grid-cols-[auto_1fr] gap-3 px-2 py-2"
                aria-current={isActive ? "step" : undefined}
              >
                {content}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function ReviewRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid min-w-0 gap-0.5">
      <div className="text-muted-foreground text-[11px]">{label}</div>
      <div className="min-w-0 truncate text-sm font-medium">{value}</div>
    </div>
  );
}
