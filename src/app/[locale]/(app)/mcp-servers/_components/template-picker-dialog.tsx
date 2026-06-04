"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { toast } from "sonner";
import { Check, ChevronLeft, ClipboardCheck, Loader2, Server, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  preferredPortalFor,
  type MunicipalityClient,
} from "@/lib/crawler/open-eplatform/municipalities.client";
import {
  createTemplateBackedMcpSetupAction,
  previewTemplateToolsAction,
} from "@/app/actions/mcp-templates";
import { generateToolDescriptionDraftAction } from "@/app/actions/ai-helpers";
import {
  ParamField,
  ParamFieldGroup,
  groupParameterEntries,
  visibleParameterEntries,
} from "./param-fields";
import { ToolCapabilityFormList } from "../[slug]/_components/tool-capability-form";
import { AuthSection } from "./auth-section";
import type {
  CollectionOption,
  CompletionModelOption,
  EmbeddingModelOption,
} from "./param-fields/types";
import type { TemplateForUi, TemplateToolForUi } from "@/app/actions/mcp-templates";
import type { McpTemplateParameter } from "@/lib/mcp/templates";
import {
  getTemplateOperatorCopy,
  getTemplateParameterOperatorCopy,
  type TemplateOperatorCopy,
} from "./template-operator-copy";

type WizardStep = 1 | 2 | 3;

type GeneratedToolDescriptionDraft = {
  toolName: string;
  description: string;
  generatedAt: string;
  modelId: string;
};

const TOTAL_WIZARD_STEPS = 3;

// Option types live in `param-fields/types` so the shared field components and
// both consumers (this picker + the edit panel) can depend on them without a
// circular import. Re-exported here for existing importers.
export type { CollectionOption, CompletionModelOption, EmbeddingModelOption };

/**
 * Wizard for instantiating an MCP server from a template.
 *
 *   Step 1 — pick a template (filtered by `templateFilter` if provided).
 *   Step 2 — fill slug + name + the template's declared parameters/setup.
 *   Step 3 — review what will be created.
 *
 * Used by both `+ New MCP server` (no filter, default to first template)
 * and `+ Expose as MCP` on a Collection page (filter to templates with at
 * least one collection_* parameter, pre-fill the Collection).
 *
 * On submit, calls the setup-aware template action and navigates to the
 * server detail page. For `api_key`-mode servers the operator then grants
 * an api_key from the detail page's "Keys with access" section.
 */
export function TemplatePickerDialog({
  open,
  onOpenChange,
  templates,
  collections,
  completionModels = [],
  embeddingModels = [],
  defaultEmbeddingModelId,
  defaultCompletionModelId,
  defaultTranscriptionModelId,
  initialParameterValues,
  templateFilter,
  triggerLabel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: TemplateForUi[];
  collections: CollectionOption[];
  completionModels?: CompletionModelOption[];
  embeddingModels?: EmbeddingModelOption[];
  /** Pre-fills `embedding_model_single` params for any selected template. */
  defaultEmbeddingModelId?: string;
  /** Pre-fills `completion_model_single` params for any selected template. */
  defaultCompletionModelId?: string;
  /** Pre-fills `transcription_model_single` params for any selected template. */
  defaultTranscriptionModelId?: string;
  initialParameterValues?: Record<string, unknown>;
  templateFilter?: (t: TemplateForUi) => boolean;
  triggerLabel?: string;
}) {
  const t = useTranslations("McpServers.templatePicker");
  const tCommon = useTranslations("Common");
  const tSurface = useTranslations("McpServers.toolSurface");
  const eligible = useMemo(
    () => (templateFilter ? templates.filter(templateFilter) : templates),
    [templates, templateFilter],
  );

  const router = useRouter();
  const [step, setStep] = useState<WizardStep>(1);
  const [templateId, setTemplateId] = useState<string>(eligible[0]?.id ?? "");
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [paramValues, setParamValues] = useState<Record<string, unknown>>(
    initialParameterValues ?? {},
  );
  // Per-server auth: `api_key` (default) or `oauth`. When oauth,
  // `inheritScopes=true` saves required_scopes=NULL (deployment-default
  // inheritance); `inheritScopes=false` saves the explicit `scopesOverride`
  // array (empty array = "no scope check").
  const [authMode, setAuthMode] = useState<"api_key" | "oauth" | "none">("api_key");
  const [inheritScopes, setInheritScopes] = useState(true);
  const [scopesOverride, setScopesOverride] = useState<string[]>([]);
  const initialCollectionSlug = useMemo(() => {
    const value = Object.values(initialParameterValues ?? {}).find(
      (v) => typeof v === "string" || (Array.isArray(v) && typeof v[0] === "string"),
    );
    if (typeof value === "string") return value;
    if (Array.isArray(value) && typeof value[0] === "string") return value[0];
    return "";
  }, [initialParameterValues]);
  const [setupMode, setSetupMode] = useState<"create" | "reuse">(
    initialCollectionSlug ? "reuse" : "create",
  );
  const [setupCollectionSlug, setSetupCollectionSlug] = useState(initialCollectionSlug);
  const [setupCollectionName, setSetupCollectionName] = useState("");
  const [setupCollectionSlugTouched, setSetupCollectionSlugTouched] = useState(false);
  const [setupCollectionNameTouched, setSetupCollectionNameTouched] = useState(false);
  const [setupCollectionModelId, setSetupCollectionModelId] = useState(
    defaultEmbeddingModelId ?? "",
  );
  const [sourceUrl, setSourceUrl] = useState("");
  const [toolOverrides, setToolOverrides] = useState<Record<string, unknown>>({});
  const [generatedDescriptionDraft, setGeneratedDescriptionDraft] =
    useState<GeneratedToolDescriptionDraft | null>(null);
  const [descriptionTouched, setDescriptionTouched] = useState(false);
  const [generatingDescription, setGeneratingDescription] = useState(false);
  const [descriptionError, setDescriptionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Parameter-exact tool list for step 3, materialized from the operator's
  // entered params (so conditional tools like deep_retrieve are accurate).
  // `null` until loaded — the review falls back to the template's preview list.
  const [reviewTools, setReviewTools] = useState<TemplateToolForUi[] | null>(null);

  useEffect(() => {
    if (!open) {
      // Reset state when the dialog closes (delayed so the close animation
      // doesn't show flicker on top of the reset).
      setTimeout(() => {
        setStep(1);
        setTemplateId(eligible[0]?.id ?? "");
        setSlug("");
        setName("");
        setParamValues(initialParameterValues ?? {});
        setAuthMode("api_key");
        setInheritScopes(true);
        setScopesOverride([]);
        setSetupMode(initialCollectionSlug ? "reuse" : "create");
        setSetupCollectionSlug(initialCollectionSlug);
        setSetupCollectionName("");
        setSetupCollectionSlugTouched(false);
        setSetupCollectionNameTouched(false);
        setSetupCollectionModelId(defaultEmbeddingModelId ?? "");
        setSourceUrl("");
        setToolOverrides({});
        setGeneratedDescriptionDraft(null);
        setDescriptionTouched(false);
        setGeneratingDescription(false);
        setDescriptionError(null);
        setSubmitting(false);
        setReviewTools(null);
      }, 200);
    }
  }, [open, eligible, initialParameterValues, initialCollectionSlug, defaultEmbeddingModelId]);

  const selectedTemplate = eligible.find((t) => t.id === templateId) ?? null;
  const selectedTemplateCopy = selectedTemplate
    ? getTemplateOperatorCopy(t, selectedTemplate)
    : null;
  // Slug is a locale-independent URL part, so the example follows the chosen
  // template rather than a single generic string (a transcription server
  // shouldn't be hinted with "min-webbplats"). The template id is itself a
  // valid slug; freeform servers fall back to the generic placeholder.
  const slugPlaceholder = selectedTemplate?.id ?? t("slugPlaceholder");
  const collectionSourceSetup =
    selectedTemplate?.setup?.kind === "collection_source" ? selectedTemplate.setup : null;
  const parameterEntries = selectedTemplate
    ? Object.entries(selectedTemplate.parameters).filter(
        ([key]) => key !== collectionSourceSetup?.collectionParam,
      )
    : [];
  const setupDriverParameterEntries = collectionSourceSetup
    ? parameterEntries.filter(([, decl]) => decl.type === "municipality")
    : [];
  const remainingParameterEntries = collectionSourceSetup
    ? parameterEntries.filter(([, decl]) => decl.type !== "municipality")
    : parameterEntries;
  const collectionSlugTaken =
    setupMode === "create" &&
    collections.some((collection) => collection.slug === setupCollectionSlug);

  // Derived view of parameter values that overlays deployment-wide model
  // defaults for any `embedding_model_single` / `completion_model_single` /
  // `transcription_model_single` param the operator hasn't filled in. Mirrors
  // the server-side `fillModelDefaults` so the wizard's required-field gate
  // matches what provisioning would accept. Rerank is intentionally excluded
  // (blank = plain dense ranking). Re-derived per render (cheap — template
  // parameter sets are tiny), so flipping templates immediately shows the
  // right pre-fill without an effect. Operator edits override because
  // `paramValues` is spread last.
  const effectiveParamValues: Record<string, unknown> = (() => {
    if (!selectedTemplate) return paramValues;
    const seeded: Record<string, unknown> = {};
    for (const [key, decl] of Object.entries(selectedTemplate.parameters)) {
      if (decl.type === "embedding_model_single" && defaultEmbeddingModelId) {
        seeded[key] = defaultEmbeddingModelId;
      } else if (decl.type === "completion_model_single" && defaultCompletionModelId) {
        seeded[key] = defaultCompletionModelId;
      } else if (decl.type === "transcription_model_single" && defaultTranscriptionModelId) {
        seeded[key] = defaultTranscriptionModelId;
      }
    }
    return { ...seeded, ...paramValues };
  })();

  function onParamChange(paramKey: string, value: unknown) {
    setParamValues((prev) => ({ ...prev, [paramKey]: value }));
  }

  // Templates with a switchable tool (knowledge) render the unified per-tool
  // card surface; others keep the plain ParamFieldGroup form. Mirrors the
  // detail page's gate so create + detail look the same.
  const capabilities = selectedTemplate?.capabilities ?? null;
  const useCapabilityUi =
    !collectionSourceSetup && !!capabilities?.toggles.some((toggle) => !toggle.locked);

  function onSlugChange(next: string) {
    setSlug(next);
    if (setupMode === "create" && !setupCollectionSlugTouched) {
      setSetupCollectionSlug(uniqueCollectionSlug(next, collections));
    }
  }

  function onNameChange(next: string) {
    setName(next);
    if (setupMode === "create" && !setupCollectionNameTouched) {
      setSetupCollectionName(next);
    }
  }

  function onSetupModeChange(next: "create" | "reuse") {
    setSetupMode(next);
    if (next === "create") {
      if (!setupCollectionSlugTouched)
        setSetupCollectionSlug(uniqueCollectionSlug(slug, collections));
      if (!setupCollectionNameTouched) setSetupCollectionName(name);
    }
  }

  function onMunicipalityPick(municipality: MunicipalityClient) {
    const portal = preferredPortalFor(municipality);
    if (portal) setSourceUrl(portal);
  }

  const requiredParamsReady = (() => {
    if (!selectedTemplate) return false;
    return Object.entries(selectedTemplate.parameters)
      .filter(([key]) => key !== collectionSourceSetup?.collectionParam)
      .every(
        ([key, decl]) =>
          !("required" in decl && decl.required) ||
          parameterHasValue(decl, effectiveParamValues[key]),
      );
  })();

  // Source URL is required only when creating a new collection. Reusing an
  // already-populated collection needs no new source — leave it blank.
  const sourceUrlOptional = setupMode === "reuse";
  const sourceUrlIsReady =
    !collectionSourceSetup ||
    (sourceUrlOptional && sourceUrl.trim() === "") ||
    isValidHttpUrl(sourceUrl);
  const setupIsReady = !collectionSourceSetup
    ? true
    : Boolean(
        sourceUrlIsReady &&
        setupCollectionSlug &&
        (setupMode !== "create" || !collectionSlugTaken) &&
        (setupMode === "reuse" || (setupCollectionName && setupCollectionModelId)),
      );
  const canReview = Boolean(
    selectedTemplate && slug && name && requiredParamsReady && setupIsReady,
  );

  // Defaults aren't backfilled into state — fields show them via the
  // derived `effectiveParamValues` above. The submitted payload uses the
  // derived values too, so the seeded default lands on the server even if
  // the operator never touched the field. Other parameter defaults (e.g.
  // `defaultValue` on number fields) still flow through the template's
  // server-side schema.

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedTemplate) return;
    const submitter =
      "submitter" in e.nativeEvent
        ? ((e.nativeEvent as SubmitEvent).submitter as HTMLElement)
        : null;
    const submitIntent = submitter?.dataset.submitIntent;
    if (step !== 3 || submitIntent !== "create") {
      if (canReview) {
        setStep(3);
        void loadReviewTools();
        void generateDescriptionDraft(false);
      }
      return;
    }
    setSubmitting(true);
    try {
      const auth =
        authMode === "api_key"
          ? ({ mode: "api_key" } as const)
          : authMode === "none"
            ? ({ mode: "none" } as const)
            : ({
                mode: "oauth",
                requiredScopes: inheritScopes ? null : scopesOverride,
              } as const);
      const created = await createTemplateBackedMcpSetupAction({
        templateId: selectedTemplate.id,
        parameterValues: effectiveParamValues,
        ...(collectionSourceSetup
          ? {
              ...(sourceUrl.trim() ? { source: { url: sourceUrl } } : {}),
              collection:
                setupMode === "create"
                  ? {
                      mode: "create" as const,
                      slug: setupCollectionSlug,
                      name: setupCollectionName,
                      embeddingModelId: setupCollectionModelId,
                    }
                  : { mode: "reuse" as const, slug: setupCollectionSlug },
              runOnCreate: true,
            }
          : {}),
        mcp: { slug, name, auth, toolOverrides },
      });
      const createdSlug = created.mcpServer.slug;
      onOpenChange(false);
      router.push(`/mcp-servers/${createdSlug}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastCreateFailed"));
      setSubmitting(false);
    }
  }

  async function generateDescriptionDraft(force = false) {
    if (!selectedTemplate || !canReview) return;
    if (!selectedTemplate.toolDescription?.policy.helperGeneration) return;
    if (!force && descriptionTouched) return;
    setGeneratingDescription(true);
    setDescriptionError(null);
    try {
      const pendingCollections =
        collectionSourceSetup && setupCollectionSlug
          ? [
              {
                slug: setupCollectionSlug,
                name:
                  setupMode === "create"
                    ? setupCollectionName || setupCollectionSlug
                    : (collections.find((c) => c.slug === setupCollectionSlug)?.name ??
                      setupCollectionSlug),
                sourceUrl: sourceUrl.trim() || undefined,
                crawlType: collectionSourceSetup.requiredCrawlType,
              },
            ]
          : [];
      const draft = await generateToolDescriptionDraftAction({
        templateId: selectedTemplate.id,
        serverName: name,
        serverSlug: slug,
        parameterValues: generationParameterValues(),
        pendingCollections,
      });
      if (draft.ok) {
        setGeneratedDescriptionDraft({
          toolName: draft.toolName,
          description: draft.description,
          generatedAt: draft.generatedAt,
          modelId: draft.modelId,
        });
        setToolOverrides((prev) => ({
          ...prev,
          [draft.toolName]: {
            description: draft.description,
            source: "generated",
            generatedAt: draft.generatedAt,
            modelId: draft.modelId,
          },
        }));
      }
    } catch (err) {
      setDescriptionError(err instanceof Error ? err.message : t("toolDescriptionGenerateFailed"));
    } finally {
      setGeneratingDescription(false);
    }
  }

  function generationParameterValues(): Record<string, unknown> {
    if (!collectionSourceSetup) return effectiveParamValues;
    return {
      ...effectiveParamValues,
      [collectionSourceSetup.collectionParam]: setupCollectionSlug,
    };
  }

  // Materialize the exact tool list for step 3 from the entered params, so the
  // review reflects conditional tools (e.g. knowledge's deep_retrieve). Falls
  // back to the template's preview list if materialize can't run yet.
  async function loadReviewTools() {
    if (!selectedTemplate) return;
    const fallback = selectedTemplate.tools;
    try {
      const tools = await previewTemplateToolsAction(
        selectedTemplate.id,
        generationParameterValues(),
      );
      setReviewTools(tools.length > 0 ? tools : fallback);
    } catch {
      setReviewTools(fallback);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(90vh,780px)] max-h-[90vh] flex-col overflow-hidden p-0 sm:max-w-5xl">
        <div className="grid min-h-0 flex-1 md:grid-cols-[260px_minmax(0,1fr)]">
          <aside className="bg-surface-2/55 border-border flex min-h-0 flex-col gap-5 border-b p-5 md:border-r md:border-b-0">
            <div className="grid gap-2 pr-8 md:pr-0">
              <div className="bg-background ring-border flex size-9 items-center justify-center rounded-lg ring-1">
                <Server className="text-brand size-4" />
              </div>
              <div className="grid gap-1">
                <div className="font-heading text-base leading-tight font-medium">
                  {triggerLabel ?? t("step1Title")}
                </div>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  {t("wizardDescription")}
                </p>
              </div>
            </div>

            <WizardRail step={step} onStepSelect={setStep} />

            {selectedTemplate ? (
              <div className="border-border bg-background/70 mt-auto hidden rounded-lg border p-3 md:grid md:gap-2">
                <div className="text-muted-foreground font-mono text-[10px] tracking-wide uppercase">
                  {t("selectedTemplate")}
                </div>
                <div className="grid min-w-0 gap-1">
                  <div className="truncate text-sm font-medium">{selectedTemplateCopy?.name}</div>
                  <code className="text-muted-foreground truncate font-mono text-[11px]">
                    {selectedTemplate.id}
                  </code>
                </div>
              </div>
            ) : null}
          </aside>

          <form onSubmit={onSubmit} className="grid min-h-0 grid-rows-[1fr_auto]">
            <div className="min-h-0 overflow-y-auto px-5 py-5 md:px-7 md:py-6">
              {step === 1 ? (
                <div className="grid gap-5">
                  <DialogHeader className="pr-8 md:pr-0">
                    <div className="flex items-center justify-between gap-3">
                      <DialogTitle className="leading-tight">
                        {t("chooseTemplateTitle")}
                      </DialogTitle>
                      <span className="text-muted-foreground font-mono text-[10px] tracking-wide whitespace-nowrap uppercase">
                        {t("stepIndicator", { current: 1, total: TOTAL_WIZARD_STEPS })}
                      </span>
                    </div>
                    <DialogDescription>{t("step1Description")}</DialogDescription>
                  </DialogHeader>

                  <div className="grid gap-2">
                    <div className="text-muted-foreground font-mono text-[10px] tracking-wide uppercase">
                      {t("availableTemplates", { count: eligible.length })}
                    </div>
                    {eligible.length === 0 ? (
                      <p className="border-border-subtle text-muted-foreground rounded-lg border border-dashed px-3 py-10 text-center text-[12px]">
                        {t("noTemplates")}
                      </p>
                    ) : (
                      <ul className="border-border bg-background divide-border overflow-hidden rounded-lg border">
                        {eligible.map((tpl) => {
                          const isSelected = tpl.id === templateId;
                          const copy = getTemplateOperatorCopy(t, tpl);
                          return (
                            <li key={tpl.id} className="min-w-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setTemplateId(tpl.id);
                                  setToolOverrides({});
                                  setGeneratedDescriptionDraft(null);
                                  setDescriptionTouched(false);
                                  setDescriptionError(null);
                                  setReviewTools(null);
                                }}
                                aria-pressed={isSelected}
                                className={cn(
                                  "grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 border-l-2 px-3 py-3 text-left transition-colors",
                                  isSelected
                                    ? "border-l-brand bg-brand-muted"
                                    : "hover:bg-surface-2 border-l-transparent",
                                )}
                              >
                                <span
                                  aria-hidden
                                  className={cn(
                                    "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border-2 transition-colors",
                                    isSelected ? "border-brand" : "border-border-strong",
                                  )}
                                >
                                  {isSelected ? (
                                    <span className="bg-brand size-2.5 rounded-full" />
                                  ) : null}
                                </span>
                                <span className="grid min-w-0 gap-1">
                                  <span className="font-medium tracking-[-0.005em]">
                                    {copy.name}
                                  </span>
                                  <span className="text-muted-foreground text-[12px] leading-snug">
                                    {copy.description}
                                  </span>
                                  {tpl.tools.length > 0 ? (
                                    <span className="mt-1 flex flex-wrap items-center gap-1">
                                      <span className="text-muted-foreground mr-0.5 font-mono text-[9px] tracking-wide uppercase">
                                        {t("toolsLabel")}
                                      </span>
                                      {tpl.tools.map((tool) => (
                                        <Badge
                                          key={tool.toolName}
                                          variant="soft"
                                          className="font-mono text-[10px] font-normal"
                                        >
                                          {tool.toolName}
                                        </Badge>
                                      ))}
                                    </span>
                                  ) : null}
                                </span>
                                <code className="text-muted-foreground mt-0.5 shrink-0 font-mono text-[10px]">
                                  {tpl.id}
                                </code>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>
              ) : null}

              {step === 2 ? (
                <div className="grid gap-6">
                  <DialogHeader className="pr-8 md:pr-0">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => setStep(1)}
                          className="text-muted-foreground shrink-0"
                          aria-label={t("backToStep1AriaLabel")}
                        >
                          <ChevronLeft className="size-4" />
                        </Button>
                        <div className="grid min-w-0 gap-1">
                          <DialogTitle className="min-w-0 leading-tight">
                            {t("configureTitle", {
                              templateName: selectedTemplateCopy?.name ?? "",
                            })}
                          </DialogTitle>
                          <DialogDescription>
                            <Badge variant="soft" className="mr-2 font-mono text-[10px]">
                              {t("templateBadge", { templateId: selectedTemplate?.id ?? "" })}
                            </Badge>
                            {selectedTemplateCopy?.description}
                          </DialogDescription>
                        </div>
                      </div>
                      <span className="text-muted-foreground pt-0.5 font-mono text-[10px] tracking-wide whitespace-nowrap uppercase">
                        {t("stepIndicator", { current: 2, total: TOTAL_WIZARD_STEPS })}
                      </span>
                    </div>
                  </DialogHeader>

                  <section className="grid gap-4">
                    <div className="grid gap-3 md:grid-cols-2">
                      <div className="grid gap-2">
                        <Label htmlFor="t-slug">{t("slugLabel")}</Label>
                        <Input
                          id="t-slug"
                          required
                          pattern="^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$"
                          placeholder={slugPlaceholder}
                          value={slug}
                          onChange={(e) => onSlugChange(e.target.value)}
                        />
                        <p className="text-muted-foreground text-[11px]">
                          {t("slugHelp", { pattern: "/mcp/{slug}" })}
                        </p>
                      </div>
                      <div className="grid content-start gap-2">
                        <Label htmlFor="t-name">{t("nameLabel")}</Label>
                        <Input
                          id="t-name"
                          required
                          placeholder={t("namePlaceholder")}
                          value={name}
                          onChange={(e) => onNameChange(e.target.value)}
                        />
                      </div>
                    </div>

                    <AuthSection
                      mode={authMode}
                      inherit={inheritScopes}
                      scopes={scopesOverride}
                      onModeChange={setAuthMode}
                      onInheritChange={setInheritScopes}
                      onScopesChange={setScopesOverride}
                    />

                    {setupDriverParameterEntries.map(([key, decl]) => (
                      <ParamField
                        key={key}
                        templateId={selectedTemplate?.id ?? ""}
                        paramKey={key}
                        decl={decl}
                        value={effectiveParamValues[key]}
                        collections={collections}
                        completionModels={completionModels}
                        embeddingModels={embeddingModels}
                        onChange={(v) => onParamChange(key, v)}
                        onMunicipalityPick={onMunicipalityPick}
                      />
                    ))}

                    {collectionSourceSetup ? (
                      <TemplateSetupFields
                        setup={collectionSourceSetup}
                        sourceUrl={sourceUrl}
                        sourceUrlLocked={setupDriverParameterEntries.length > 0}
                        onSourceUrlChange={setSourceUrl}
                        mode={setupMode}
                        onModeChange={onSetupModeChange}
                        collectionSlug={setupCollectionSlug}
                        collectionSlugTaken={collectionSlugTaken}
                        onCollectionSlugChange={(v) => {
                          setSetupCollectionSlugTouched(true);
                          setSetupCollectionSlug(v);
                        }}
                        collectionName={setupCollectionName}
                        onCollectionNameChange={(v) => {
                          setSetupCollectionNameTouched(true);
                          setSetupCollectionName(v);
                        }}
                        embeddingModelId={setupCollectionModelId}
                        onEmbeddingModelIdChange={setSetupCollectionModelId}
                        collections={collections}
                        embeddingModels={embeddingModels}
                      />
                    ) : null}

                    {useCapabilityUi && capabilities && selectedTemplate ? (
                      <>
                        {capabilities.dataSourceParams.length > 0 ? (
                          <div className="grid gap-3">
                            <h3 className="text-sm font-medium tracking-[-0.01em]">
                              {tSurface("dataSourceTitle")}
                            </h3>
                            {capabilities.dataSourceParams.map(([key, decl]) => (
                              <ParamField
                                key={key}
                                templateId={selectedTemplate.id}
                                paramKey={key}
                                decl={decl}
                                value={effectiveParamValues[key]}
                                collections={collections}
                                completionModels={completionModels}
                                embeddingModels={embeddingModels}
                                onChange={(v) => onParamChange(key, v)}
                              />
                            ))}
                          </div>
                        ) : null}
                        <ToolCapabilityFormList
                          templateId={selectedTemplate.id}
                          capabilities={capabilities}
                          values={effectiveParamValues}
                          onParamChange={onParamChange}
                          collections={collections}
                          embeddingModels={embeddingModels}
                          completionModels={completionModels}
                        />
                      </>
                    ) : (
                      groupParameterEntries(
                        visibleParameterEntries(remainingParameterEntries, effectiveParamValues),
                      ).map((group) => (
                        <ParamFieldGroup
                          key={group.key}
                          group={group}
                          templateId={selectedTemplate?.id ?? ""}
                          values={effectiveParamValues}
                          collections={collections}
                          completionModels={completionModels}
                          embeddingModels={embeddingModels}
                          onParamChange={onParamChange}
                          onMunicipalityPick={onMunicipalityPick}
                        />
                      ))
                    )}
                  </section>
                </div>
              ) : null}

              {step === 3 && selectedTemplate ? (
                <TemplateReview
                  template={selectedTemplate}
                  tools={reviewTools ?? selectedTemplate.tools}
                  templateCopy={selectedTemplateCopy}
                  slug={slug}
                  name={name}
                  authMode={authMode}
                  inheritScopes={inheritScopes}
                  scopes={scopesOverride}
                  setup={collectionSourceSetup}
                  setupMode={setupMode}
                  collectionSlug={setupCollectionSlug}
                  collectionName={setupCollectionName}
                  embeddingModelId={setupCollectionModelId}
                  sourceUrl={sourceUrl}
                  toolOverrides={toolOverrides}
                  generatedDescriptionDraft={generatedDescriptionDraft}
                  generatingDescription={generatingDescription}
                  descriptionError={descriptionError}
                  onRegenerateDescription={() => generateDescriptionDraft(true)}
                  onRevertDescription={(toolName) => {
                    setDescriptionTouched(true);
                    setGeneratedDescriptionDraft(null);
                    setToolOverrides((prev) => {
                      const next = { ...prev };
                      delete next[toolName];
                      return next;
                    });
                  }}
                  onDescriptionChange={(toolName, description) => {
                    setDescriptionTouched(true);
                    setGeneratedDescriptionDraft(null);
                    setToolOverrides((prev) => ({
                      ...prev,
                      [toolName]: { description, source: "manual" },
                    }));
                  }}
                  collections={collections}
                  embeddingModels={embeddingModels}
                  parameterValues={effectiveParamValues}
                />
              ) : null}
            </div>

            <div className="bg-muted/50 border-border flex flex-col-reverse gap-2 border-t p-4 sm:flex-row sm:justify-between">
              <Button
                type="button"
                variant="ghost"
                onClick={() =>
                  step === 1 ? onOpenChange(false) : setStep((step - 1) as WizardStep)
                }
              >
                {step === 1 ? tCommon("cancel") : t("back")}
              </Button>
              {step === 1 ? (
                <Button type="button" onClick={() => setStep(2)} disabled={!selectedTemplate}>
                  {t("next")}
                </Button>
              ) : step === 2 ? (
                <Button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (canReview) {
                      setStep(3);
                      void loadReviewTools();
                      void generateDescriptionDraft(false);
                    }
                  }}
                  disabled={!canReview}
                >
                  {t("review")}
                </Button>
              ) : (
                <Button
                  type="submit"
                  data-submit-intent="create"
                  disabled={submitting || !canReview}
                >
                  {submitting ? t("creating") : t("create")}
                </Button>
              )}
            </div>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function WizardRail({
  step,
  onStepSelect,
}: {
  step: WizardStep;
  onStepSelect: (step: WizardStep) => void;
}) {
  const t = useTranslations("McpServers.templatePicker.steps");
  const items: Array<{ value: WizardStep; title: string; description: string }> = [
    { value: 1, title: t("template"), description: t("templateDescription") },
    { value: 2, title: t("configure"), description: t("configureDescription") },
    { value: 3, title: t("review"), description: t("reviewDescription") },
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

function TemplateReview({
  template,
  tools,
  templateCopy,
  slug,
  name,
  authMode,
  inheritScopes,
  scopes,
  setup,
  setupMode,
  collectionSlug,
  collectionName,
  embeddingModelId,
  sourceUrl,
  toolOverrides,
  generatedDescriptionDraft,
  generatingDescription,
  descriptionError,
  onRegenerateDescription,
  onRevertDescription,
  onDescriptionChange,
  collections,
  embeddingModels,
  parameterValues,
}: {
  template: TemplateForUi;
  tools: TemplateToolForUi[];
  templateCopy: TemplateOperatorCopy | null;
  slug: string;
  name: string;
  authMode: "api_key" | "oauth" | "none";
  inheritScopes: boolean;
  scopes: string[];
  setup: Extract<NonNullable<TemplateForUi["setup"]>, { kind: "collection_source" }> | null;
  setupMode: "create" | "reuse";
  collectionSlug: string;
  collectionName: string;
  embeddingModelId: string;
  sourceUrl: string;
  toolOverrides: Record<string, unknown>;
  generatedDescriptionDraft: GeneratedToolDescriptionDraft | null;
  generatingDescription: boolean;
  descriptionError: string | null;
  onRegenerateDescription: () => void;
  onRevertDescription: (toolName: string) => void;
  onDescriptionChange: (toolName: string, description: string) => void;
  collections: CollectionOption[];
  embeddingModels: EmbeddingModelOption[];
  parameterValues: Record<string, unknown>;
}) {
  const t = useTranslations("McpServers.templatePicker");
  const tAuth = useTranslations("McpServers.authMode");
  const tParameter = useTranslations("McpServers.templateParameters");
  const visibleParams = Object.entries(template.parameters).filter(
    ([key]) => key !== setup?.collectionParam,
  );
  const reusedCollection = collections.find((c) => c.slug === collectionSlug);
  const selectedModel = embeddingModels.find((m) => m.id === embeddingModelId);
  const descriptionPolicy = template.toolDescription?.policy ?? {
    enabled: true,
    helperGeneration: false,
  };
  const toolName =
    generatedDescriptionDraft?.toolName ??
    Object.keys(toolOverrides)[0] ??
    template.toolDescription?.toolName ??
    defaultToolNameForTemplate(template.id);
  const toolOverride = toolOverrides[toolName] as { description?: string } | undefined;
  const defaultDescription = template.toolDescription?.defaultDescription ?? "";
  const description = toolOverride?.description ?? defaultDescription;
  const hasDescriptionDiff = defaultDescription.trim() !== description.trim();
  const diffSegments = useMemo(
    () => buildDescriptionDiff(defaultDescription, description),
    [defaultDescription, description],
  );
  const authLabel =
    authMode === "api_key"
      ? tAuth("apiKey")
      : authMode === "oauth"
        ? tAuth("oauth")
        : tAuth("none");
  const scopesLabel =
    authMode !== "oauth"
      ? null
      : inheritScopes
        ? t("reviewInheritsScopes")
        : scopes.length > 0
          ? scopes.join(" ")
          : t("reviewNoScopes");

  return (
    <div className="grid gap-6">
      <DialogHeader className="pr-8 md:pr-0">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <div className="bg-brand-muted text-brand mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg">
              <ClipboardCheck className="size-4" />
            </div>
            <div className="grid min-w-0 gap-1">
              <DialogTitle className="leading-tight">{t("reviewTitle")}</DialogTitle>
              <DialogDescription>{t("reviewDescription")}</DialogDescription>
            </div>
          </div>
          <span className="text-muted-foreground pt-0.5 font-mono text-[10px] tracking-wide whitespace-nowrap uppercase">
            {t("stepIndicator", { current: 3, total: TOTAL_WIZARD_STEPS })}
          </span>
        </div>
      </DialogHeader>

      <div className="grid gap-3 lg:grid-cols-2">
        <ReviewCard title={t("reviewServerTitle")}>
          <ReviewRow
            label={t("reviewTemplate")}
            value={templateCopy?.name ?? template.name}
            meta={template.id}
          />
          <ReviewRow label={t("slugLabel")} value={`/mcp/${slug}`} />
          <ReviewRow label={t("nameLabel")} value={name} />
          <ReviewRow label={t("reviewAuth")} value={authLabel} meta={scopesLabel ?? undefined} />
        </ReviewCard>

        {setup ? (
          <ReviewCard title={t("reviewDataTitle")}>
            <ReviewRow label={t("setup.sourceUrlLabel")} value={sourceUrl} />
            <ReviewRow
              label={t("setup.collectionModeLabel")}
              value={
                setupMode === "create" ? t("setup.createCollection") : t("setup.reuseCollection")
              }
            />
            <ReviewRow
              label={t("reviewCollection")}
              value={
                setupMode === "create"
                  ? collectionName || collectionSlug
                  : (reusedCollection?.name ?? collectionSlug)
              }
              meta={collectionSlug}
            />
            {setupMode === "create" ? (
              <ReviewRow
                label={t("setup.embeddingModelLabel")}
                value={selectedModel?.name ?? embeddingModelId}
                meta={selectedModel ? `${selectedModel.dim}d` : undefined}
              />
            ) : null}
          </ReviewCard>
        ) : (
          <ReviewCard title={t("reviewDataTitle")}>
            <p className="text-muted-foreground text-sm">{t("reviewParameterOnly")}</p>
          </ReviewCard>
        )}
      </div>

      {visibleParams.length > 0 ? (
        <ReviewCard title={t("reviewParametersTitle")}>
          <div className="grid gap-2 md:grid-cols-2">
            {visibleParams.map(([key, decl]) => (
              <ReviewRow
                key={key}
                label={getTemplateParameterOperatorCopy(tParameter, template.id, key, decl).label}
                value={parameterValueLabel(parameterValues[key])}
              />
            ))}
          </div>
        </ReviewCard>
      ) : null}

      {tools.length > 0 ? (
        <ReviewCard title={t("toolsExposed.title")}>
          <ul className="grid gap-3">
            {tools.map((tool) => (
              <li key={tool.toolName} className="grid min-w-0 gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{tool.title}</span>
                  <code className="text-muted-foreground font-mono text-[11px]">
                    {tool.toolName}
                  </code>
                </div>
                {tool.description ? (
                  <p className="text-muted-foreground text-[12px] leading-snug">
                    {tool.description}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </ReviewCard>
      ) : null}

      {descriptionPolicy.enabled ? (
        <ReviewCard title={t("toolDescription.title")}>
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-3">
              <div className="grid min-w-0 gap-0.5">
                <Label htmlFor="generated-tool-description">
                  {t("toolDescription.label", { toolName })}
                </Label>
                <p className="text-muted-foreground text-[11px]">{t("toolDescription.help")}</p>
              </div>
              {descriptionPolicy.helperGeneration ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={onRegenerateDescription}
                  disabled={generatingDescription}
                >
                  {generatingDescription ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="size-3.5" />
                  )}
                  {generatingDescription
                    ? t("toolDescription.generating")
                    : t("toolDescription.regenerate")}
                </Button>
              ) : null}
            </div>
            <Textarea
              id="generated-tool-description"
              rows={5}
              maxLength={1000}
              value={description}
              placeholder={t("toolDescription.placeholder")}
              onChange={(event) => onDescriptionChange(toolName, event.target.value)}
              disabled={generatingDescription}
            />
            <div className="flex items-center justify-between gap-3">
              <p className="text-muted-foreground text-[11px]">
                {t("toolDescription.count", { count: description.length })}
              </p>
              <div className="flex items-center gap-2">
                {hasDescriptionDiff ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onRevertDescription(toolName)}
                    disabled={generatingDescription}
                  >
                    {t("toolDescription.revertToTemplate")}
                  </Button>
                ) : null}
                {descriptionError ? (
                  <p className="text-destructive text-[11px]">{descriptionError}</p>
                ) : null}
              </div>
            </div>
            {hasDescriptionDiff ? (
              <div className="border-border bg-muted/30 grid gap-2 rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-medium">{t("toolDescription.diffTitle")}</h4>
                  <div className="text-muted-foreground flex items-center gap-3 text-[11px]">
                    <span className="inline-flex items-center gap-1">
                      <span className="size-2 rounded-full bg-emerald-500/20 ring-1 ring-emerald-500/25" />
                      {t("toolDescription.diffAdded")}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="bg-destructive/20 ring-destructive/25 size-2 rounded-full ring-1" />
                      {t("toolDescription.diffRemoved")}
                    </span>
                  </div>
                </div>
                <p className="text-foreground max-h-44 overflow-y-auto text-sm leading-6 whitespace-pre-wrap">
                  {diffSegments.map((segment, index) => {
                    if (segment.kind === "added") {
                      return (
                        <ins
                          key={index}
                          className="rounded bg-emerald-500/15 px-0.5 text-emerald-900 no-underline dark:text-emerald-200"
                        >
                          {segment.text}
                        </ins>
                      );
                    }
                    if (segment.kind === "removed") {
                      return (
                        <del
                          key={index}
                          className="bg-destructive/15 text-destructive rounded px-0.5"
                        >
                          {segment.text}
                        </del>
                      );
                    }
                    return <span key={index}>{segment.text}</span>;
                  })}
                </p>
              </div>
            ) : null}
          </div>
        </ReviewCard>
      ) : null}

      {setup ? (
        <Alert>
          <AlertDescription className="text-xs">
            {t("setupReview", {
              crawlType: setup.requiredCrawlType,
            })}
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

function defaultToolNameForTemplate(templateId: string): string {
  switch (templateId) {
    case "open-eplatform":
      return "search_eservices";
    case "grounding":
      return "get_chat_grounding";
    case "apps-demo":
      return "show_greeting";
    case "file-workbench":
      return "ingest_urls";
    case "knowledge":
    default:
      return "search_knowledge";
  }
}

type DescriptionDiffSegment = {
  kind: "same" | "added" | "removed";
  text: string;
};

function buildDescriptionDiff(from: string, to: string): DescriptionDiffSegment[] {
  const oldTokens = tokenizeDescription(from);
  const newTokens = tokenizeDescription(to);
  const lcs: number[][] = Array.from({ length: oldTokens.length + 1 }, () =>
    Array(newTokens.length + 1).fill(0),
  );

  for (let i = oldTokens.length - 1; i >= 0; i -= 1) {
    for (let j = newTokens.length - 1; j >= 0; j -= 1) {
      const oldToken = oldTokens[i]!;
      const newToken = newTokens[j]!;
      lcs[i]![j] =
        oldToken === newToken
          ? lcsValue(lcs, i + 1, j + 1) + 1
          : Math.max(lcsValue(lcs, i + 1, j), lcsValue(lcs, i, j + 1));
    }
  }

  const segments: DescriptionDiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < oldTokens.length && j < newTokens.length) {
    const oldToken = oldTokens[i]!;
    const newToken = newTokens[j]!;
    if (oldToken === newToken) {
      pushDiffSegment(segments, "same", oldToken);
      i += 1;
      j += 1;
    } else if (lcsValue(lcs, i + 1, j) >= lcsValue(lcs, i, j + 1)) {
      pushDiffSegment(segments, "removed", oldToken);
      i += 1;
    } else {
      pushDiffSegment(segments, "added", newToken);
      j += 1;
    }
  }
  while (i < oldTokens.length) {
    pushDiffSegment(segments, "removed", oldTokens[i]!);
    i += 1;
  }
  while (j < newTokens.length) {
    pushDiffSegment(segments, "added", newTokens[j]!);
    j += 1;
  }
  return segments;
}

function lcsValue(matrix: number[][], i: number, j: number): number {
  return matrix[i]?.[j] ?? 0;
}

function tokenizeDescription(value: string): string[] {
  return value.match(/\s+|[^\s]+/g) ?? [];
}

function pushDiffSegment(
  segments: DescriptionDiffSegment[],
  kind: DescriptionDiffSegment["kind"],
  text: string,
) {
  const last = segments.at(-1);
  if (last?.kind === kind) {
    last.text += text;
  } else {
    segments.push({ kind, text });
  }
}

function ReviewCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-border bg-card grid content-start gap-3 rounded-lg border p-4">
      <h3 className="text-sm font-medium">{title}</h3>
      <div className="grid gap-3">{children}</div>
    </section>
  );
}

function ReviewRow({ label, value, meta }: { label: string; value: string; meta?: string }) {
  return (
    <div className="grid min-w-0 gap-0.5">
      <div className="text-muted-foreground text-[11px]">{label}</div>
      <div className="min-w-0 truncate text-sm font-medium">{value}</div>
      {meta ? (
        <div className="text-muted-foreground truncate font-mono text-[11px]">{meta}</div>
      ) : null}
    </div>
  );
}

function parameterHasValue(decl: McpTemplateParameter, value: unknown): boolean {
  switch (decl.type) {
    case "collection_list":
      return Array.isArray(value) && value.length > 0;
    case "collection_single":
    case "string":
    case "completion_model_single":
    case "embedding_model_single":
    case "rerank_model_single":
    case "transcription_model_single":
    case "municipality":
      return typeof value === "string" && value.trim().length > 0;
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    default:
      return false;
  }
}

function parameterValueLabel(value: unknown): string {
  if (Array.isArray(value)) return value.length > 0 ? value.join(", ") : "-";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value === null || value === undefined || value === "") return "-";
  return String(value);
}

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function uniqueCollectionSlug(base: string, collections: CollectionOption[]): string {
  const trimmed = base.trim();
  if (!trimmed) return "";
  const taken = new Set(collections.map((collection) => collection.slug));
  if (!taken.has(trimmed)) return trimmed;
  for (let i = 2; ; i += 1) {
    const candidate = `${trimmed}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

// ---------------------------------------------------------------------------
// Setup section — generic template-provisioned data backing
// ---------------------------------------------------------------------------

function TemplateSetupFields({
  setup,
  sourceUrl,
  sourceUrlLocked,
  onSourceUrlChange,
  mode,
  onModeChange,
  collectionSlug,
  collectionSlugTaken,
  onCollectionSlugChange,
  collectionName,
  onCollectionNameChange,
  embeddingModelId,
  onEmbeddingModelIdChange,
  collections,
  embeddingModels,
}: {
  setup: Extract<NonNullable<TemplateForUi["setup"]>, { kind: "collection_source" }>;
  sourceUrl: string;
  sourceUrlLocked: boolean;
  onSourceUrlChange: (v: string) => void;
  mode: "create" | "reuse";
  onModeChange: (v: "create" | "reuse") => void;
  collectionSlug: string;
  collectionSlugTaken: boolean;
  onCollectionSlugChange: (v: string) => void;
  collectionName: string;
  onCollectionNameChange: (v: string) => void;
  embeddingModelId: string;
  onEmbeddingModelIdChange: (v: string) => void;
  collections: CollectionOption[];
  embeddingModels: EmbeddingModelOption[];
}) {
  const t = useTranslations("McpServers.templatePicker.setup");
  const reusableCollections = collections.filter((c) => {
    const types = c.sourceCrawlTypes ?? [];
    return types.length === 0 || types.every((type) => type === setup.requiredCrawlType);
  });

  return (
    <div className="border-border bg-surface-2/35 grid gap-4 rounded-lg border p-4">
      <div className="grid gap-1">
        <div className="text-sm font-medium tracking-[-0.005em]">{t("title")}</div>
        <p className="text-muted-foreground text-[11px]">
          {t("description", { crawlType: setup.requiredCrawlType })}
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(280px,0.8fr)]">
        <div className="grid content-start gap-2">
          <Label htmlFor="setup-source-url">{t("sourceUrlLabel")}</Label>
          <Input
            id="setup-source-url"
            type="url"
            required={mode === "create"}
            placeholder={setup.sourceUrlPlaceholder ?? t("sourceUrlPlaceholder")}
            value={sourceUrl}
            disabled={sourceUrlLocked}
            onChange={(e) => onSourceUrlChange(e.target.value)}
          />
          {mode === "reuse" ? (
            <p className="text-muted-foreground text-[11px]">{t("sourceUrlReuseHint")}</p>
          ) : null}
        </div>

        <div className="grid gap-2">
          <Label>{t("collectionModeLabel")}</Label>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1">
            <label className="border-border bg-background hover:bg-surface-2 flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-sm">
              <input
                type="radio"
                className="accent-brand mt-1"
                checked={mode === "create"}
                onChange={() => onModeChange("create")}
              />
              <span className="grid gap-0.5">
                <span className="font-medium">{t("createCollection")}</span>
                <span className="text-muted-foreground text-[11px]">
                  {t("createCollectionHelp")}
                </span>
              </span>
            </label>
            <label className="border-border bg-background hover:bg-surface-2 flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-sm">
              <input
                type="radio"
                className="accent-brand mt-1"
                checked={mode === "reuse"}
                onChange={() => onModeChange("reuse")}
              />
              <span className="grid gap-0.5">
                <span className="font-medium">{t("reuseCollection")}</span>
                <span className="text-muted-foreground text-[11px]">
                  {t("reuseCollectionHelp")}
                </span>
              </span>
            </label>
          </div>
        </div>
      </div>

      {mode === "create" ? (
        <div className="grid gap-3 rounded-md border border-dashed p-3">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="setup-collection-name">{t("collectionNameLabel")}</Label>
              <Input
                id="setup-collection-name"
                required
                value={collectionName}
                onChange={(e) => onCollectionNameChange(e.target.value)}
                placeholder={t("collectionNamePlaceholder")}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="setup-collection-slug">{t("collectionSlugLabel")}</Label>
              <Input
                id="setup-collection-slug"
                required
                pattern="^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$"
                aria-invalid={collectionSlugTaken || undefined}
                value={collectionSlug}
                onChange={(e) => onCollectionSlugChange(e.target.value)}
                placeholder={t("collectionSlugPlaceholder")}
              />
              {collectionSlugTaken ? (
                <p className="text-destructive text-[11px]">{t("collectionSlugTaken")}</p>
              ) : null}
            </div>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="setup-embedding-model">{t("embeddingModelLabel")}</Label>
            <Select
              value={embeddingModelId}
              onValueChange={(v) => v && onEmbeddingModelIdChange(v as string)}
              required
            >
              <SelectTrigger id="setup-embedding-model" className="w-full min-w-0">
                <SelectValue placeholder={t("embeddingModelPlaceholder")}>
                  {(v: unknown) => {
                    const m = embeddingModels.find((m) => m.id === v);
                    return m ? `${m.name} (${m.dim}d)` : t("embeddingModelPlaceholder");
                  }}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {embeddingModels.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.name} ({m.dim}d)
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      ) : (
        <div className="grid gap-2 rounded-md border border-dashed p-3">
          <Label htmlFor="setup-existing-collection">{t("existingCollectionLabel")}</Label>
          <Select
            value={collectionSlug}
            onValueChange={(v) => v && onCollectionSlugChange(v as string)}
            required
          >
            <SelectTrigger id="setup-existing-collection" className="w-full min-w-0">
              <SelectValue placeholder={t("existingCollectionPlaceholder")}>
                {(v: unknown) => {
                  const c = reusableCollections.find((c) => c.slug === v);
                  return c ? `${c.name} (${c.slug})` : t("existingCollectionPlaceholder");
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {reusableCollections.map((c) => (
                <SelectItem key={c.id} value={c.slug}>
                  {c.name} ({c.slug})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-[11px]">
            {t("dedicatedHelp", { crawlType: setup.requiredCrawlType })}
          </p>
        </div>
      )}
    </div>
  );
}
