"use client";

/**
 * Create an endpoint from a template — a 4-step wizard (① Typ, ② Grunder,
 * ③ Verktyg, ④ Granska) mirroring the api-key "New grant" wizard. Step ① is a
 * card select (RadioGroupCard) of template types, same primitive as the grant
 * dialog's endpoint-scope choice. The one click-flow that
 * stands up a template-backed MCP server with its tools + models configured,
 * instead of editing `/config` JSON. Submits via `createServerFromTemplateAction`
 * (which resolves derived models + validates).
 */
import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Server } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import { createServerFromTemplateAction, type TemplateForUi } from "@/app/actions/mcp-templates";
import { AuthSection, type AuthMode } from "./auth-section";
import {
  TemplateParameterForm,
  type TemplateCollectionOption,
  type TemplateModelOptions,
} from "./template-parameter-form";
import {
  getTemplateOperatorCopy,
  getTemplateParameterOperatorCopy,
} from "./template-operator-copy";
import { toggleRowTitle } from "./tool-groups";
import {
  WizardRail,
  WizardReviewRow,
  WizardStepHeader,
  type WizardStepItem,
} from "../../_components/wizard";

type WizardStep = 1 | 2 | 3 | 4;
const TOTAL_STEPS = 4;

function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/** Seed form values from a template's declared defaults (mirrors provisioning). */
function defaultsFor(template: TemplateForUi): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(template.parameters).map(([k, p]) => {
      if ("defaultValue" in p && p.defaultValue !== undefined) return [k, p.defaultValue];
      switch (p.type) {
        case "collection_list":
          return [k, []];
        case "boolean":
          return [k, false];
        case "string":
        case "secret":
        case "municipality":
          return [k, ""];
        default:
          // Model pickers, numbers, collection_single: stay undefined so the
          // server-side resolver fills deployment defaults (a "" would both
          // block default-filling and fail the z.uuid() parameter schema).
          return [k, undefined];
      }
    }),
  );
}

export function NewEndpointDialog({
  templates,
  modelOptions,
  collectionOptions,
  grantOptions,
}: {
  templates: TemplateForUi[];
  modelOptions: TemplateModelOptions;
  collectionOptions: TemplateCollectionOption[];
  grantOptions: { id: string; name: string }[];
}) {
  const router = useRouter();
  const t = useTranslations("McpServers.config");
  const tp = useTranslations("McpServers.templateParameters");
  const tpick = useTranslations("McpServers.templatePicker");
  const tAuth = useTranslations("McpServers.authMode");
  const tCommon = useTranslations("Common");

  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<WizardStep>(1);
  const [templateId, setTemplateId] = useState("");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>("none");
  const [inherit, setInherit] = useState(true);
  const [scopes, setScopes] = useState<string[]>([]);
  const [grantId, setGrantId] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [submitting, setSubmitting] = useState(false);

  const template = templates.find((x) => x.id === templateId) ?? null;
  const basicsValid = name.trim().length > 0 && slug.trim().length > 0;
  const step1Valid = !!template && basicsValid;

  function reset() {
    setOpen(false);
    setTimeout(() => {
      setStep(1);
      setTemplateId("");
      setName("");
      setSlug("");
      setSlugEdited(false);
      setValues({});
      setAuthMode("none");
      setInherit(true);
      setScopes([]);
      setGrantId(null);
      setSubmitting(false);
    }, 200);
  }
  function pickTemplate(id: string) {
    setTemplateId(id);
    const tpl = templates.find((x) => x.id === id);
    setValues(tpl ? defaultsFor(tpl) : {});
  }
  function onNameChange(v: string) {
    setName(v);
    if (!slugEdited) setSlug(slugify(v));
  }
  function goNext() {
    if (step === 1 && !template) return;
    if (step === 2 && !basicsValid) return;
    setStep((step + 1) as WizardStep);
  }

  async function onCreate() {
    if (!template || !step1Valid) return;
    setSubmitting(true);
    try {
      const auth =
        authMode === "oauth" || authMode === "enterprise_oauth"
          ? { mode: authMode, ...(inherit ? {} : { requiredScopes: scopes }), grantId }
          : { mode: authMode };
      const created = await createServerFromTemplateAction({
        slug,
        name,
        templateId,
        parameterValues: values,
        auth,
      });
      reset();
      router.push(`/mcp-servers/${created.slug}`);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("createFailed"));
      setSubmitting(false);
    }
  }

  const railSteps: WizardStepItem[] = [
    { value: 1, title: t("templateStepTitle"), description: t("templateStepShort") },
    { value: 2, title: t("step1Title"), description: t("step1Short") },
    { value: 3, title: t("step2Title"), description: t("step2Short") },
    { value: 4, title: t("step3Title"), description: t("step3Short") },
  ];

  const collectionsSelected = (template?.capabilities?.dataSourceParams ?? []).reduce((n, [k]) => {
    const v = values[k];
    return n + (Array.isArray(v) ? v.length : v ? 1 : 0);
  }, 0);
  const enabledTools = (template?.capabilities?.toggles ?? [])
    .filter((tg) => values[tg.flagKey] === true)
    .map((tg) =>
      toggleRowTitle(
        tg,
        getTemplateParameterOperatorCopy(tp, template!.id, tg.flagKey, tg.flagDecl).label,
      ),
    );

  return (
    <>
      <Button type="button" onClick={() => setOpen(true)} disabled={templates.length === 0}>
        {t("new")}
      </Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : reset())}>
        <DialogContent className="flex h-[min(90vh,760px)] max-h-[90vh] flex-col overflow-hidden p-0 sm:max-w-3xl">
          <div className="grid min-h-0 flex-1 md:grid-cols-[240px_minmax(0,1fr)]">
            <aside className="bg-surface-2/55 border-border flex min-h-0 flex-col gap-5 border-b p-5 md:border-r md:border-b-0">
              <div className="grid gap-2 pr-8 md:pr-0">
                <div className="bg-background ring-border flex size-9 items-center justify-center rounded-lg ring-1">
                  <Server className="text-brand size-4" />
                </div>
                <div className="grid gap-1">
                  <div className="font-heading text-base leading-tight font-medium">
                    {t("createTitle")}
                  </div>
                  <p className="text-muted-foreground text-xs leading-relaxed">
                    {t("createSubtitle")}
                  </p>
                </div>
              </div>
              <WizardRail
                steps={railSteps}
                current={step}
                onStepSelect={(s) => setStep(s as WizardStep)}
              />
            </aside>

            <div className="grid min-h-0 grid-rows-[1fr_auto]">
              <div className="min-h-0 overflow-y-auto px-5 py-5 md:px-7 md:py-6">
                {step === 1 ? (
                  <div className="grid gap-5">
                    <WizardStepHeader
                      title={t("templateStepTitle")}
                      description={t("templateStepDescription")}
                      indicator={t("stepIndicator", { current: 1, total: TOTAL_STEPS })}
                    />
                    <RadioGroup
                      value={templateId}
                      onValueChange={(v) => v && pickTemplate(v as string)}
                      className="grid gap-2"
                    >
                      {templates.map((tpl) => {
                        const copy = getTemplateOperatorCopy(tpick, tpl);
                        return (
                          <RadioGroupCard
                            key={tpl.id}
                            value={tpl.id}
                            title={copy.name}
                            description={copy.description}
                          />
                        );
                      })}
                    </RadioGroup>
                  </div>
                ) : null}

                {step === 2 && template ? (
                  <div className="grid gap-5">
                    <WizardStepHeader
                      title={t("step1Title")}
                      description={t("step1Description")}
                      indicator={t("stepIndicator", { current: 2, total: TOTAL_STEPS })}
                    />
                    <div className="grid gap-1.5">
                      <Label htmlFor="ne-name">{t("name")}</Label>
                      <Input
                        id="ne-name"
                        autoFocus
                        value={name}
                        onChange={(e) => onNameChange(e.target.value)}
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor="ne-slug">{t("slug")}</Label>
                      <Input
                        id="ne-slug"
                        value={slug}
                        className="font-mono"
                        onChange={(e) => {
                          setSlug(e.target.value);
                          setSlugEdited(true);
                        }}
                      />
                    </div>
                    <AuthSection
                      mode={authMode}
                      inherit={inherit}
                      scopes={scopes}
                      grantOptions={grantOptions}
                      grantId={grantId}
                      onModeChange={setAuthMode}
                      onInheritChange={setInherit}
                      onScopesChange={setScopes}
                      onGrantChange={setGrantId}
                    />
                    <TemplateParameterForm
                      template={template}
                      section="collections"
                      values={values}
                      onChange={(k, v) => setValues((s) => ({ ...s, [k]: v }))}
                      modelOptions={modelOptions}
                      collectionOptions={collectionOptions}
                      disabled={submitting}
                    />
                  </div>
                ) : null}

                {step === 3 && template ? (
                  <div className="grid gap-5">
                    <WizardStepHeader
                      title={t("step2Title")}
                      description={t("step2Description")}
                      indicator={t("stepIndicator", { current: 3, total: TOTAL_STEPS })}
                    />
                    <TemplateParameterForm
                      template={template}
                      section="config"
                      values={values}
                      onChange={(k, v) => setValues((s) => ({ ...s, [k]: v }))}
                      modelOptions={modelOptions}
                      collectionOptions={collectionOptions}
                      disabled={submitting}
                    />
                  </div>
                ) : null}

                {step === 4 && template ? (
                  <div className="grid gap-5">
                    <WizardStepHeader
                      title={t("step3Title")}
                      description={t("step3Description")}
                      indicator={t("stepIndicator", { current: 4, total: TOTAL_STEPS })}
                    />
                    <div className="border-border bg-card grid gap-3 rounded-lg border p-4">
                      <WizardReviewRow
                        label={t("template")}
                        value={getTemplateOperatorCopy(tpick, template).name}
                      />
                      <WizardReviewRow label={t("name")} value={name.trim() || "—"} />
                      <WizardReviewRow label={t("slug")} value={slug.trim() || "—"} />
                      <WizardReviewRow
                        label={t("authMode")}
                        value={tAuth(authMode === "api_key" ? "apiKey" : authMode)}
                      />
                      <WizardReviewRow
                        label={t("reviewCollections")}
                        value={String(collectionsSelected)}
                      />
                      <WizardReviewRow
                        label={t("reviewTools")}
                        value={enabledTools.length ? enabledTools.join(", ") : "—"}
                      />
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="bg-muted/50 border-border flex flex-col-reverse gap-2 border-t p-4 sm:flex-row sm:justify-between">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => (step === 1 ? reset() : setStep((step - 1) as WizardStep))}
                  disabled={submitting}
                >
                  {step === 1 ? tCommon("cancel") : t("back")}
                </Button>
                {step === 4 ? (
                  <Button type="button" onClick={onCreate} disabled={submitting || !step1Valid}>
                    {submitting ? t("creating") : t("create")}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    onClick={goNext}
                    disabled={(step === 1 && !template) || (step === 2 && !basicsValid)}
                  >
                    {t("next")}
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
