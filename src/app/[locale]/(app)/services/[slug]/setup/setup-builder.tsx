"use client";

/**
 * The resumable service builder — knowledge → behaviour → destination →
 * review/publish over one persisted draft. Every mutation is a server action
 * against the service aggregate, so leaving and returning resumes from the
 * same derived position. Destination selection lives in local state until
 * publish persists it as the channel's publication intent.
 */
import { useCallback, useEffect, useMemo, useState, useTransition, type FormEvent } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  CircleAlert,
  ExternalLink,
  Globe,
  Library,
  Loader2,
  NotebookPen,
  Plus,
  Send,
  ShieldCheck,
  Sparkles,
  Table2,
  Webhook,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { formatCost } from "@/lib/format";
import { toast } from "sonner";

import { Link, useRouter } from "@/i18n/navigation";
import {
  provisionServiceKnowledgeAction,
  publishServiceChannelAction,
  saveServiceSetupStateAction,
  updateServiceAction,
} from "@/app/actions/services";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import type {
  ServiceInputChoice,
  ServicePublishDestination,
  ServiceSetupState,
  ServiceSetupStep,
} from "@/lib/schemas/service";
import {
  enabledGroups,
  toggleGroup,
  type ServiceCapabilityGroup,
} from "@/lib/services/capability-groups";
import { requiresCollections } from "@/lib/services/input-paths";
import type { ServiceDocumentStats } from "@/lib/services/document-stats";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageHeader } from "@/components/ui/page-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { WizardRail } from "../../../_components/wizard";
import type { SourceTypeCardKey } from "../../../_components/add-source-type-picker";
import { ServiceBehaviorSwitches } from "../_components/service-behavior-switches";
import { DatasetCapabilityHint } from "../_components/dataset-capability-hint";
import {
  ServiceKnowledgeSourceOptions,
  ServiceKnowledgeSourcePreview,
} from "../_components/service-knowledge-source-options";
import {
  ServiceUploadPanel,
  ServiceUploadedFilesList,
  type ServiceKnowledgeFiles,
} from "../_components/service-upload-panel";
import { ServiceContentTargetControl } from "../_components/service-content-target";
import {
  AddServiceCollectionDialog,
  CollectionRowMenu,
} from "../_components/service-knowledge-actions";
import {
  KnowledgeSliceField,
  type KnowledgeSliceOption,
} from "@/app/[locale]/(app)/_components/knowledge-slice-field";
import {
  buildDestination,
  DestinationChooser,
  destinationNeedsSurface,
  destinationReady,
  destinationStateFromDraft,
  type DestinationIntegrationOption,
  type DestinationState,
} from "../_components/destination-chooser";
import {
  CredentialRevealDialog,
  type RevealedCredential,
} from "../_components/credential-reveal-dialog";

export type SetupKnowledge = ServiceKnowledgeFiles & { serviceCount: number };

/** Registry-derived integration option for the destination chooser. */
export type SetupIntegrationOption = DestinationIntegrationOption;

type Props = {
  slug: string;
  name: string;
  purpose: string | null;
  capabilities: Capability[];
  knowledge: SetupKnowledge[];
  documentStats: ServiceDocumentStats;
  /** Non-file sources (web/dataset/curated/push) across the declared spaces. */
  sourceCount: number;
  /** Dataset sources + tabular uploads (CSV/XLSX) — drives the Dataset-capability hint. */
  tabularSignalCount: number;
  /** The same sources listed — so an attached website/dataset is visible here. */
  sources: {
    id: string;
    kind: "web" | "push" | "dataset" | "curated";
    name: string;
    collectionSlug: string;
    collectionName: string;
  }[];
  attachable: { id: string; name: string }[];
  /** The service's declared content-tag slice (avgränsning); null = whole corpus. */
  knowledgeTags: string[] | null;
  /** Approved vocabulary options for the slice picker. */
  knowledgeTagOptions: KnowledgeSliceOption[];
  /** Instance-wide disabled source types (admin setting) — hidden from the palette. */
  disabledSourceTypes: SourceTypeCardKey[];
  hasDefaultModel: boolean;
  /**
   * How many runtime-policy axes the service overrides. The builder never asks
   * about models — the Review step only reports whether anything was set
   * elsewhere, so an operator is not surprised by a pinned model at publish.
   */
  policyOverrides: number;
  /**
   * All-time recorded indexing spend for the declared spaces (one entry per
   * currency) — climbs live while sources ingest, since the builder refreshes
   * until ingest settles.
   */
  indexingCost: { currency: string; amount: number }[];
  /** Registry-driven destination options (one entry per integration with a service adapter). */
  integrations: SetupIntegrationOption[];
  canPublish: boolean;
  setupState: ServiceSetupState | null;
};

/**
 * The four ways content reaches a service, each bound to the capability group
 * that opens it. Ephemeral files and open data need no kunskapsyta at all.
 */
const INPUT_CHOICE_CARDS: {
  choice: ServiceInputChoice;
  group: ServiceCapabilityGroup;
}[] = [
  { choice: "ephemeralFiles", group: "analyzeFiles" },
  { choice: "durableKnowledge", group: "answerFromKnowledge" },
  { choice: "datasets", group: "queryDatasets" },
  { choice: "externalSources", group: "searchOpenData" },
];

type StepId = ServiceSetupStep;
// No separate policy step: runtime configuration is a deployment default, and
// the Review step shows it as a read-only row.
const STEPS: StepId[] = ["inputs", "behavior", "destination", "review"];

export function SetupBuilder(props: Props) {
  const t = useTranslations("Services.builder");
  const router = useRouter();

  const persistedDraft = props.setupState?.publicationDraft;
  const persistedDestination = persistedDraft?.destination;
  const persistedAck = persistedDraft?.accessAcknowledgedAt !== undefined;
  const persistedDestinationComplete =
    persistedAck &&
    persistedDestination !== undefined &&
    !destinationNeedsSurface(persistedDestination);
  const requestedStep = props.setupState?.step ?? "inputs";
  const initialStep: StepId =
    requestedStep === "review" && !persistedDestinationComplete ? "destination" : requestedStep;
  const [step, setStep] = useState<StepId>(initialStep);

  // Destination-choice state — persisted as the setup draft, committed at publish.
  const [dest, setDest] = useState<DestinationState>(() =>
    destinationStateFromDraft(persistedDestination, persistedAck, props.integrations, props.name),
  );

  const [inputChoices, setInputChoices] = useState<ServiceInputChoice[]>(
    () => props.setupState?.inputChoices ?? [],
  );

  const persistSetup = useCallback(
    async (nextStep: StepId, nextDest: DestinationState, nextChoices: ServiceInputChoice[]) => {
      const destination = buildDestination(nextDest, props.slug);
      await saveServiceSetupStateAction(props.slug, {
        step: nextStep,
        ...(nextChoices.length > 0 ? { inputChoices: nextChoices } : {}),
        ...(destination
          ? {
              publicationDraft: {
                destination,
                ...(nextDest.acknowledged
                  ? {
                      accessAcknowledgedAt: new Date().toISOString(),
                      accessAcknowledgedBy: "operator",
                    }
                  : {}),
              },
            }
          : {}),
      });
    },
    [props.slug],
  );

  /**
   * Update the choice + persist in one step. Any change to the destination
   * invalidates the acknowledgment (`keepAck` is only for the ack toggle
   * itself), mirroring the "changing the destination re-asks" rule.
   */
  function updateDest(patch: Partial<DestinationState>, opts: { keepAck?: boolean } = {}) {
    const next: DestinationState = {
      ...dest,
      ...patch,
      acknowledged: opts.keepAck ? (patch.acknowledged ?? dest.acknowledged) : false,
    };
    setDest(next);
    void persistSetup(step, next, inputChoices);
  }

  /** The Inputs step's choice cards — persisted so a resumed draft reopens on them. */
  function updateChoices(next: ServiceInputChoice[]) {
    setInputChoices(next);
    void persistSetup(step, dest, next);
  }

  function goToStep(next: StepId) {
    setStep(next);
    void persistSetup(next, dest, inputChoices);
  }

  // Keep the review gate live while uploads or auto-ingesting sources settle.
  // Empty push sources deliberately do not poll: they wait for an external write.
  const anyPending = props.knowledge.some((k) =>
    k.files.some((f) => f.status === "queued" || f.status === "processing"),
  );
  const waitingForSourceIngest =
    props.documentStats.ready + props.documentStats.pending + props.documentStats.failed === 0 &&
    props.sources.some((source) => source.kind === "web" || source.kind === "dataset");
  useEffect(() => {
    if (!anyPending && !waitingForSourceIngest) return;
    const stopSourcePollingAt = Date.now() + 2 * 60 * 1000;
    const timer = setInterval(() => {
      if (!anyPending && Date.now() >= stopSourcePollingAt) {
        clearInterval(timer);
        return;
      }
      router.refresh();
    }, 4000);
    return () => clearInterval(timer);
  }, [anyPending, router, waitingForSourceIngest]);

  const stepItems = useMemo(
    () =>
      STEPS.map((id, index) => ({
        value: index + 1,
        title: t(`steps.${id}.title`),
        description: t(`steps.${id}.description`),
      })),
    [t],
  );
  const currentIndex = STEPS.indexOf(step);

  const destinationValue = buildDestination(dest, props.slug);
  const canLeaveDestination = destinationReady(destinationValue, dest.acknowledged);

  // The publish precondition, evaluated at the step that can still fix it.
  // Mirrors the server gate: indexed source documents and genuinely queued
  // uploads count as usable knowledge; a configured-but-empty source does not.
  const hasKnowledgeContent = props.documentStats.ready + props.documentStats.pending > 0;

  // The input step is satisfied either by real knowledge content OR by a
  // behavior that needs none (an ephemeral file analysis). Replaces the old
  // pin on "at least one kunskapsyta with a document in it".
  const inputReady =
    (!requiresCollections(props.capabilities) && props.capabilities.length > 0) ||
    hasKnowledgeContent ||
    waitingForSourceIngest;

  const maxNavigable =
    step === "inputs"
      ? inputReady
        ? 2
        : 1
      : step === "behavior"
        ? 3
        : canLeaveDestination
          ? 4
          : 3;

  return (
    <div className="grid gap-7">
      <PageHeader
        className="mb-0"
        backHref="/services"
        backLabel={t("backToServices")}
        eyebrow={t("eyebrow")}
        title={props.name}
        subtitle={props.purpose ?? undefined}
      />

      <div className="grid items-start gap-8 lg:grid-cols-[250px_minmax(0,1fr)]">
        <div className="top-24 grid gap-4 lg:sticky">
          <WizardRail
            steps={stepItems}
            current={currentIndex + 1}
            maxNavigable={maxNavigable}
            onStepSelect={(value) => goToStep(STEPS[value - 1] ?? "inputs")}
          />
          <p className="text-muted-foreground text-[11px] leading-relaxed">{t("draftPersists")}</p>
        </div>

        <div className="grid min-w-0 gap-4">
          {step === "inputs" ? (
            <InputsStep
              {...props}
              hasKnowledgeContent={hasKnowledgeContent}
              ingesting={waitingForSourceIngest}
              inputChoices={inputChoices}
              onChoicesChange={updateChoices}
              onContinue={() => goToStep("behavior")}
            />
          ) : null}
          {step === "behavior" ? (
            <BehaviorStep
              slug={props.slug}
              capabilities={props.capabilities}
              tabularSignalCount={props.tabularSignalCount}
              onBack={() => goToStep("inputs")}
              onContinue={() => goToStep("destination")}
            />
          ) : null}
          {step === "destination" ? (
            <DestinationStep
              slug={props.slug}
              canPublish={props.canPublish}
              integrations={props.integrations}
              dest={dest}
              onChange={updateDest}
              destinationValue={destinationValue}
              onBack={() => goToStep("behavior")}
              onContinue={() => goToStep("review")}
            />
          ) : null}
          {step === "review" ? (
            <ReviewStep
              {...props}
              destination={destinationValue}
              acknowledged={dest.acknowledged}
              hasKnowledgeContent={hasKnowledgeContent}
              onBack={() => goToStep("destination")}
              onFixKnowledge={() => goToStep("inputs")}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Inputs — how content reaches the service. A kunskapsyta is ONE option.
// ---------------------------------------------------------------------------

function InputsStep(
  props: Props & {
    /** Indexed or genuinely queued documents exist — the publish precondition. */
    hasKnowledgeContent: boolean;
    /** A source is attached but its first ingest hasn't landed yet. */
    ingesting: boolean;
    /** The operator's persisted input-path choices. */
    inputChoices: ServiceInputChoice[];
    onChoicesChange: (next: ServiceInputChoice[]) => void;
    onContinue: () => void;
  },
) {
  const t = useTranslations("Services.builder.knowledge");
  const tInputs = useTranslations("Services.builder.inputs");
  const tSlice = useTranslations("ApiKeys.scope.knowledgeSlice");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [reuseOpen, setReuseOpen] = useState(false);
  const [reuseId, setReuseId] = useState("");
  const [slice, setSlice] = useState<Set<string>>(new Set(props.knowledgeTags ?? []));

  /**
   * The avgränsning saves per toggle (like the capability cards): the update
   * command re-stamps every live channel grant, so the declaration and the
   * enforcement can never drift while the operator experiments.
   */
  function updateSlice(next: Set<string>) {
    setSlice(next);
    startTransition(async () => {
      try {
        await updateServiceAction(props.slug, {
          knowledgeTags: next.size > 0 ? [...next] : null,
        });
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      }
    });
  }

  const chosen = new Set(props.inputChoices);
  const wantsDurable = chosen.has("durableKnowledge") || chosen.has("datasets");

  /**
   * Picking an input path is picking a behavior: each card toggles the
   * capability group that actually opens that path, so the choice is durable in
   * `capabilityScope` rather than living only in the builder's draft state.
   *
   * The FIRST pick replaces the draft's default instead of unioning onto it. A
   * new service is born `["knowledge"]` — an assumption, not a decision — and
   * unioning would leave a file-analysis service still demanding a corpus, so
   * it could never publish. An empty `inputChoices` is exactly "the operator
   * has not answered this yet"; from the second pick on we union normally.
   */
  function toggleChoice(choice: ServiceInputChoice, group: ServiceCapabilityGroup) {
    const on = !chosen.has(choice);
    const next = on
      ? [...props.inputChoices, choice]
      : props.inputChoices.filter((c) => c !== choice);
    const base = props.inputChoices.length === 0 ? [] : props.capabilities;
    props.onChoicesChange(next);
    startTransition(async () => {
      try {
        await updateServiceAction(props.slug, {
          capabilities: toggleGroup(base, group, on),
        });
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      }
    });
  }

  const choiceCards = (
    <Card className="grid gap-3 px-5 py-5">
      <div className="grid gap-1">
        <h2 className="text-[15px] font-semibold">{tInputs("title")}</h2>
        <p className="text-muted-foreground text-[12px] leading-relaxed">{tInputs("lede")}</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {INPUT_CHOICE_CARDS.map((card) => {
          const active = chosen.has(card.choice);
          return (
            <button
              key={card.choice}
              type="button"
              disabled={pending}
              onClick={() => toggleChoice(card.choice, card.group)}
              aria-pressed={active}
              className={`grid gap-1 rounded-md border px-3.5 py-3 text-left transition-colors ${
                active
                  ? "border-brand/50 bg-surface-1"
                  : "border-border-subtle hover:bg-surface-1/60"
              }`}
            >
              <span className="text-[13px] font-medium">
                {tInputs(`card.${card.choice}.title`)}
              </span>
              <span className="text-muted-foreground text-[11.5px] leading-relaxed">
                {tInputs(`card.${card.choice}.body`)}
              </span>
            </button>
          );
        })}
      </div>
      {props.inputChoices.length === 0 ? (
        <p className="text-muted-foreground text-[11.5px]">{tInputs("pickOne")}</p>
      ) : null}
    </Card>
  );

  // A service that reads no durable corpus is complete here: nothing to attach,
  // nothing to index. Only the durable/dataset choices open the space machinery.
  if (!wantsDurable && props.knowledge.length === 0) {
    return (
      <div className="grid gap-4">
        {choiceCards}
        <StepFooter>
          <Button onClick={props.onContinue} disabled={props.capabilities.length === 0}>
            {t("continue")}
          </Button>
        </StepFooter>
      </div>
    );
  }

  function createDedicated() {
    startTransition(async () => {
      try {
        await provisionServiceKnowledgeAction(props.slug, {});
        toast.success(t("spaceCreated"));
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      }
    });
  }

  function attachExisting() {
    if (!reuseId) return;
    startTransition(async () => {
      try {
        await provisionServiceKnowledgeAction(props.slug, { collectionId: reuseId });
        toast.success(t("spaceAttached"));
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      }
    });
  }

  if (props.knowledge.length === 0) {
    return (
      <div className="grid gap-4">
        {choiceCards}
        {!props.hasDefaultModel ? (
          <PrereqCard
            text={t("noModel")}
            href={`/providers?next=${encodeURIComponent(`/services/${props.slug}/setup`)}`}
            linkLabel={t("noModelCta")}
            note={t("draftSurvives")}
          />
        ) : null}
        <Card className="grid gap-3 px-5 py-5">
          <div className="grid gap-1">
            <h2 className="text-[15px] font-semibold">{t("createTitle")}</h2>
            <p className="text-muted-foreground text-[12px] leading-relaxed">{t("createBody")}</p>
          </div>
          <div>
            <Button onClick={createDedicated} disabled={pending || !props.hasDefaultModel}>
              {pending ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
              ) : (
                <Plus className="size-3.5" aria-hidden />
              )}
              {t("createCta")}
            </Button>
          </div>
          <div className="border-border-subtle border-t pt-3">
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground text-[12px] underline underline-offset-4"
              onClick={() => setReuseOpen((v) => !v)}
            >
              {t("advancedToggle")}
            </button>
            {reuseOpen ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Select value={reuseId} onValueChange={(v) => setReuseId(v ?? "")}>
                  <SelectTrigger className="w-72">
                    <SelectValue placeholder={t("reusePlaceholder")}>
                      {(v) => props.attachable.find((c) => c.id === v)?.name ?? v}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {props.attachable.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button variant="outline" onClick={attachExisting} disabled={!reuseId || pending}>
                  {t("reuseCta")}
                </Button>
              </div>
            ) : null}
          </div>
        </Card>
        <ServiceKnowledgeSourcePreview disabledSourceTypes={props.disabledSourceTypes} />
      </div>
    );
  }

  const documentCount = props.knowledge.reduce((count, space) => count + space.files.length, 0);
  const hasConnectedContent = props.sources.length > 0 || documentCount > 0;

  return (
    <div className="grid gap-4">
      {choiceCards}
      <Card padding="none" className="overflow-hidden">
        <div className="grid gap-1 px-5 py-4">
          <h2 className="text-[15px] font-semibold">{t("workspaceTitle")}</h2>
          <p className="text-muted-foreground max-w-2xl text-[12px] leading-relaxed">
            {t("workspaceLede")}
          </p>
        </div>

        <section className="border-border-subtle grid gap-3 border-t px-5 py-4">
          <div className="grid gap-1">
            <div className="flex items-center gap-2">
              <Library className="text-muted-foreground size-4" strokeWidth={1.75} aria-hidden />
              <h3 className="text-[14px] font-semibold">{t("scopeTitle")}</h3>
            </div>
            <p className="text-muted-foreground text-[12px] leading-relaxed">
              {t("scopeLede", { count: props.knowledge.length })}
            </p>
          </div>
          <ServiceContentTargetControl service={props.slug} spaces={props.knowledge} showSingle />
          {/* Power feature: collapsed unless a slice is already declared — but an
              active avgränsning is never hidden (badge on the trigger). */}
          <Collapsible defaultOpen={(props.knowledgeTags?.length ?? 0) > 0}>
            <CollapsibleTrigger className="group text-foreground hover:text-brand inline-flex w-fit items-center gap-2 text-[12px] font-medium">
              <ChevronDown
                className="size-3.5 transition-transform group-data-[panel-open]:rotate-180"
                aria-hidden
              />
              {tSlice("label")}
              {slice.size > 0 ? (
                <Badge variant="outline" className="border-tag/25 bg-tag-muted text-tag">
                  {slice.size}
                </Badge>
              ) : null}
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-3 overflow-hidden">
              <KnowledgeSliceField
                options={props.knowledgeTagOptions}
                selected={slice}
                onChange={updateSlice}
                collectionIds={props.knowledge.map((space) => space.collectionId)}
                disabled={pending}
                hideLabel
              />
            </CollapsibleContent>
          </Collapsible>
          <Collapsible>
            <CollapsibleTrigger className="group text-foreground hover:text-brand inline-flex w-fit items-center gap-2 text-[12px] font-medium">
              <ChevronDown
                className="size-3.5 transition-transform group-data-[panel-open]:rotate-180"
                aria-hidden
              />
              {t("manageSpaces")}
              <Badge variant="neutral">{t("spacesCount", { count: props.knowledge.length })}</Badge>
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-3 overflow-hidden">
              <div className="border-border-subtle overflow-hidden rounded-lg border">
                <div className="bg-surface-2/45 flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                  <span className="text-muted-foreground text-[11px]">{t("spacesManageLede")}</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <CreateServiceKnowledgeDialog
                      slug={props.slug}
                      disabled={!props.hasDefaultModel}
                    />
                    <AddServiceCollectionDialog slug={props.slug} available={props.attachable} />
                  </div>
                </div>
                <div className="divide-border-subtle grid divide-y">
                  {props.knowledge.map((space) => (
                    <div
                      key={space.collectionId}
                      className="flex items-center justify-between gap-4 px-3.5 py-3"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="bg-surface-2 border-border-subtle flex size-8 shrink-0 items-center justify-center rounded-md border">
                          <Library
                            className="text-muted-foreground size-3.5"
                            strokeWidth={1.75}
                            aria-hidden
                          />
                        </div>
                        <div className="grid min-w-0 gap-0.5">
                          <span className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="truncate text-[13px] font-medium">{space.name}</span>
                            {space.contentDefault ? (
                              <Badge variant="soft">{t("contentDefaultBadge")}</Badge>
                            ) : null}
                          </span>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="text-muted-foreground text-[11px]">
                              {space.modelName
                                ? t("spaceMeta", { model: space.modelName })
                                : t("spaceMetaBare")}
                            </span>
                            <span className="text-border">·</span>
                            <span className="text-muted-foreground text-[11px]">
                              {space.serviceCount > 1
                                ? t("spaceShared", { count: space.serviceCount - 1 })
                                : t("spaceExclusive")}
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          nativeButton={false}
                          render={<Link href={`/collections/${space.slug}`} />}
                        >
                          {t("openSpace")}
                          <ExternalLink className="size-3.5" aria-hidden />
                        </Button>
                        <CollectionRowMenu
                          slug={props.slug}
                          collectionId={space.collectionId}
                          collectionName={space.name}
                        />
                      </div>
                    </div>
                  ))}
                </div>
                <div className="text-muted-foreground bg-surface-2/45 border-border-subtle flex items-start gap-2 border-t px-3.5 py-2.5 text-[11px] leading-relaxed">
                  <ShieldCheck
                    className="mt-0.5 size-3.5 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden
                  />
                  {t("spacesScopeNote")}
                </div>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </section>

        <section className="border-border-subtle grid gap-5 border-t px-5 py-5">
          <div className="grid gap-1">
            <h3 className="text-[14px] font-semibold">{t("addTitle")}</h3>
            <p className="text-muted-foreground text-[12px] leading-relaxed">{t("addLede")}</p>
          </div>
          <ServiceKnowledgeSourceOptions
            service={props.slug}
            spaces={props.knowledge}
            variant="bare"
            showTarget={false}
            disabledSourceTypes={props.disabledSourceTypes}
          />
          <div className="border-border-subtle border-t pt-5">
            <ServiceUploadPanel
              service={props.slug}
              knowledge={props.knowledge}
              variant="section"
              showTarget={false}
              showFiles={false}
            />
          </div>
        </section>

        <section className="border-border-subtle grid gap-4 border-t px-5 py-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="grid gap-1">
              <h3 className="text-[14px] font-semibold">{t("connectedTitle")}</h3>
              <p className="text-muted-foreground text-[12px] leading-relaxed">
                {t("connectedLede")}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant="neutral">{t("sourceCount", { count: props.sources.length })}</Badge>
              <Badge variant="neutral">{t("documentCount", { count: documentCount })}</Badge>
            </div>
          </div>
          {hasConnectedContent ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="grid content-start gap-2">
                <h4 className="text-fg-2 text-[12px] font-semibold">{t("sourcesInventory")}</h4>
                {props.sources.length > 0 ? (
                  <ConnectedSourcesList sources={props.sources} />
                ) : (
                  <p className="text-muted-foreground border-border-subtle rounded-md border border-dashed px-3.5 py-4 text-[12px]">
                    {t("noConnectedSources")}
                  </p>
                )}
              </div>
              <div className="grid content-start gap-2">
                <h4 className="text-fg-2 text-[12px] font-semibold">{t("documentsInventory")}</h4>
                {documentCount > 0 ? (
                  <ServiceUploadedFilesList knowledge={props.knowledge} />
                ) : (
                  <p className="text-muted-foreground border-border-subtle rounded-md border border-dashed px-3.5 py-4 text-[12px]">
                    {t("noConnectedDocuments")}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <p className="text-muted-foreground bg-surface-2/45 border-border-subtle rounded-lg border border-dashed px-4 py-5 text-[12px] leading-relaxed">
              {t("connectedEmpty")}
            </p>
          )}
        </section>
      </Card>
      <StepFooter>
        {/* Gated here, at the step that can still fix it, rather than three
            steps later at review — the reason sits beside the button so the
            operator never has to guess what "not yet" means. */}
        <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5">
          {!props.hasKnowledgeContent ? (
            <p className="text-muted-foreground max-w-md text-right text-[12px] leading-relaxed">
              {props.ingesting ? t("continueIngesting") : t("continueBlocked")}
            </p>
          ) : null}
          <Button
            onClick={props.onContinue}
            disabled={!props.hasKnowledgeContent && !props.ingesting}
          >
            {t("continue")}
            <ArrowRight className="size-3.5" aria-hidden />
          </Button>
        </div>
      </StepFooter>
    </div>
  );
}

function CreateServiceKnowledgeDialog({ slug, disabled }: { slug: string; disabled: boolean }) {
  const t = useTranslations("Services.builder.knowledge");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => setName(""), 200);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) return;
    setSubmitting(true);
    try {
      await provisionServiceKnowledgeAction(slug, { name: trimmedName });
      toast.success(t("spaceCreated"));
      router.refresh();
      close();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <Plus className="size-3.5" aria-hidden />
        {t("createAnotherCta")}
      </Button>
      <FormDialog
        open={open}
        onOpenChange={(nextOpen) => (nextOpen ? setOpen(true) : close())}
        title={t("createAnotherTitle")}
        description={t("createAnotherBody")}
        onSubmit={onSubmit}
        submitLabel={submitting ? t("creatingSpace") : t("createAndAttach")}
        submitting={submitting}
        submitDisabled={name.trim().length === 0}
      >
        <div className="grid gap-2">
          <Label htmlFor="new-service-knowledge-name">{t("spaceNameLabel")}</Label>
          <Input
            id="new-service-knowledge-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("spaceNamePlaceholder")}
            maxLength={200}
            autoFocus
          />
        </div>
      </FormDialog>
    </>
  );
}

const SOURCE_KIND_ICON = {
  web: Globe,
  dataset: Table2,
  curated: NotebookPen,
  push: Webhook,
} as const;

/**
 * The knowledge step's proof that a non-file source landed: web/dataset/
 * curated/push sources attached to the service's declared spaces. Each row
 * links to its owning collection because the builder never edits sources itself.
 */
function ConnectedSourcesList({ sources }: { sources: Props["sources"] }) {
  const t = useTranslations("Services.builder.knowledge");
  const tKind = useTranslations("Sources.overview.kind");
  return (
    <ul className="divide-border-subtle border-border-subtle grid divide-y rounded-md border">
      {sources.map((source) => {
        const Icon = SOURCE_KIND_ICON[source.kind];
        return (
          <li key={source.id}>
            <Link
              href={`/collections/${source.collectionSlug}`}
              className="hover:bg-surface-2/60 flex items-center gap-3 px-3.5 py-2.5 transition-colors"
            >
              <Icon
                className="text-muted-foreground size-4 shrink-0"
                strokeWidth={1.75}
                aria-hidden
              />
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="truncate text-[13px] font-medium">{source.name}</span>
                <span className="text-muted-foreground truncate text-[11px]">
                  {source.collectionName}
                </span>
              </span>
              <span className="text-muted-foreground font-mono text-[10.5px] tracking-[0.08em] uppercase">
                {tKind(source.kind)}
              </span>
              <ArrowRight className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
              <span className="sr-only">{t("sourcesManage")}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Behaviour — minimum capabilities by default, operator language
// ---------------------------------------------------------------------------

function BehaviorStep({
  slug,
  capabilities,
  tabularSignalCount,
  onBack,
  onContinue,
}: {
  slug: string;
  capabilities: Capability[];
  tabularSignalCount: number;
  onBack: () => void;
  onContinue: () => void;
}) {
  const t = useTranslations("Services.builder.behavior");
  return (
    <div className="grid gap-4">
      <Card className="grid gap-1 px-5 py-4">
        <h2 className="text-[15px] font-semibold">{t("title")}</h2>
        <p className="text-muted-foreground text-[12px] leading-relaxed">{t("lede")}</p>
      </Card>
      <DatasetCapabilityHint slug={slug} capabilities={capabilities} count={tabularSignalCount} />
      <ServiceBehaviorSwitches slug={slug} capabilities={capabilities} />
      <p className="text-muted-foreground text-[12px] leading-relaxed">{t("attachmentsNote")}</p>
      <StepFooter onBack={onBack}>
        <Button onClick={onContinue}>
          {t("continue")}
          <ArrowRight className="size-3.5" aria-hidden />
        </Button>
      </StepFooter>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Destination — chooser: direct MCP (always available) + registry integrations
// ---------------------------------------------------------------------------

type DestinationStepProps = {
  slug: string;
  canPublish: boolean;
  integrations: SetupIntegrationOption[];
  dest: DestinationState;
  onChange: (patch: Partial<DestinationState>, opts?: { keepAck?: boolean }) => void;
  destinationValue: ServicePublishDestination | null;
  onBack: () => void;
  onContinue: () => void;
};

function DestinationStep(p: DestinationStepProps) {
  const t = useTranslations("Services.builder.destination");

  if (!p.canPublish) {
    return (
      <div className="grid gap-4">
        <PrereqCard text={t("noPermission")} href={null} linkLabel="" note={null} />
        <StepFooter onBack={p.onBack} />
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      <Card className="grid gap-4 px-5 py-5">
        <div className="grid gap-1">
          <h2 className="text-[15px] font-semibold">{t("title")}</h2>
          <p className="text-muted-foreground text-[12px] leading-relaxed">{t("lede")}</p>
        </div>
        <DestinationChooser
          serviceSlug={p.slug}
          integrations={p.integrations}
          value={p.dest}
          onChange={p.onChange}
          returnHref={`/services/${p.slug}/setup`}
        />
      </Card>

      <StepFooter onBack={p.onBack}>
        <Button
          onClick={p.onContinue}
          disabled={!destinationReady(p.destinationValue, p.dest.acknowledged)}
        >
          {t("continue")}
          <ArrowRight className="size-3.5" aria-hidden />
        </Button>
      </StepFooter>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Review & publish
// ---------------------------------------------------------------------------

function ReviewStep(
  props: Props & {
    destination: ServicePublishDestination | null;
    acknowledged: boolean;
    hasKnowledgeContent: boolean;
    onBack: () => void;
    /** Jumps back to the step that can actually fix missing knowledge. */
    onFixKnowledge: () => void;
  },
) {
  const t = useTranslations("Services.builder.review");
  const tGroups = useTranslations("Services.detail.behavior.group");
  const router = useRouter();
  const [publishing, setPublishing] = useState(false);
  const [credential, setCredential] = useState<RevealedCredential | null>(null);

  // Corpus rows and the corpus warning apply only to a service that READS one.
  // An ephemeral file analysis has nothing to attach and nothing to index.
  const needsCorpus = requiresCollections(props.capabilities);
  const inputReady = (!needsCorpus && props.capabilities.length > 0) || props.hasKnowledgeContent;
  const readyToPublish = destinationReady(props.destination, props.acknowledged) && inputReady;

  const destinationLabel =
    props.destination === null
      ? null
      : props.destination.kind === "direct_mcp"
        ? t("rowDestinationDirectMcp")
        : props.destination.kind === "public_mcp"
          ? t("rowDestinationPublicMcp")
          : `${props.destination.presentation.integrationLabel} · ${props.destination.presentation.destinationLabel}${props.destination.presentation.surfaceLabel ? ` · ${props.destination.presentation.surfaceLabel}` : ""}`;

  function publish() {
    const destination = props.destination;
    if (!destination || publishing) return;
    setPublishing(true);
    void (async () => {
      try {
        const result = await publishServiceChannelAction(props.slug, {
          destination,
          acknowledgeAccess: true,
        });
        if (result.credential) {
          // Show-once reveal — navigation happens when the operator closes it.
          setCredential({
            cleartext: result.credential.cleartext,
            endpoints: result.credential.endpoints,
          });
          setPublishing(false);
          return;
        }
        const channel = result.detail.channels.find((c) => c.mode === "managed_integration");
        if (channel?.lastOperationError) {
          toast.error(t("publishFailed"), { description: channel.lastOperationError });
        } else {
          toast.success(t("published"));
        }
        router.push(`/services/${props.slug}`);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
        setPublishing(false);
      }
    })();
  }

  function closeCredential() {
    setCredential(null);
    toast.success(t("published"));
    router.push(`/services/${props.slug}`);
  }

  return (
    <div className="grid gap-4">
      <Card className="grid gap-4 px-5 py-5">
        <div className="grid gap-1">
          <h2 className="text-[15px] font-semibold">{t("title")}</h2>
          <p className="text-muted-foreground text-[12px] leading-relaxed">{t("lede")}</p>
        </div>
        <dl className="divide-border-subtle grid divide-y text-[13px]">
          <ReviewRow label={t("rowInputs")}>
            {props.knowledge.length > 0
              ? t("rowInputsDurable", { count: props.knowledge.length })
              : t("rowInputsCallerSupplied")}
          </ReviewRow>
          {props.knowledge.length > 0 ? (
            <>
              <ReviewRow label={t("rowKnowledge")}>
                {props.knowledge.map((k) => k.name).join(", ")}
              </ReviewRow>
              <ReviewRow label={t("rowDocuments")}>
                {props.documentStats.ready +
                  props.documentStats.pending +
                  props.documentStats.failed >
                0
                  ? t("rowDocumentStatuses", {
                      accepted:
                        props.documentStats.ready +
                        props.documentStats.pending +
                        props.documentStats.failed,
                      ready: props.documentStats.ready,
                      pending: props.documentStats.pending,
                      failed: props.documentStats.failed,
                    })
                  : t("rowEmpty")}
              </ReviewRow>
              <ReviewRow label={t("rowSources")}>
                {props.sourceCount > 0
                  ? t("rowSourcesValue", { count: props.sourceCount })
                  : t("rowEmpty")}
              </ReviewRow>
              <ReviewRow label={t("rowIndexingCost")}>
                <IndexingCostValue entries={props.indexingCost} />
              </ReviewRow>
            </>
          ) : null}
          <ReviewRow label={t("rowBehavior")}>
            {enabledGroups(props.capabilities)
              .map((group) => tGroups(group))
              .join(", ")}
          </ReviewRow>
          <ReviewRow label={t("rowDestination")}>{destinationLabel ?? t("rowEmpty")}</ReviewRow>
          <ReviewRow label={t("rowAccess")}>
            {props.destination ? t("rowAccessScope") : t("rowEmpty")}
          </ReviewRow>
          {/* Models and retrieval are service policy, but not a wizard step:
              the defaults are right for almost every service. Reported here so
              a service that DOES override something says so before publishing. */}
          <ReviewRow label={t("rowPolicy")}>
            {props.policyOverrides === 0
              ? t("rowPolicyDeploymentDefaults")
              : t("rowPolicyOverrides", { count: props.policyOverrides })}
          </ReviewRow>
        </dl>
        {needsCorpus && !props.hasKnowledgeContent ? (
          <p className="text-warning flex items-start gap-1.5 text-[12px] leading-relaxed">
            <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              {t("noDocumentsWarning")}{" "}
              <button
                type="button"
                onClick={props.onFixKnowledge}
                className="focus-visible:ring-ring/50 rounded-sm font-semibold underline underline-offset-4 focus-visible:ring-3 focus-visible:outline-none"
              >
                {t("noDocumentsFix")}
              </button>
            </span>
          </p>
        ) : null}
        <DatasetCapabilityHint
          slug={props.slug}
          capabilities={props.capabilities}
          count={props.tabularSignalCount}
          variant="warning"
        />
        {/* Indexing only happens when there is a corpus to index. */}
        <p className="text-muted-foreground text-[12px] leading-relaxed">
          {needsCorpus ? t("publishNote") : t("publishNoteNoCorpus")}
        </p>
      </Card>

      <StepFooter onBack={props.onBack}>
        <Button onClick={publish} disabled={!readyToPublish || publishing}>
          {publishing ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <Send className="size-3.5" aria-hidden />
          )}
          {publishing ? t("publishing") : t("publishCta")}
        </Button>
      </StepFooter>

      <CredentialRevealDialog credential={credential} onDone={closeCredential} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

/**
 * Recorded indexing spend for the review card — one figure per currency
 * (never summed across), written out when nothing priced has run yet so the
 * row still says something instead of a bare dash.
 */
function IndexingCostValue({ entries }: { entries: { currency: string; amount: number }[] }) {
  const t = useTranslations("Services.builder.review");
  const format = useFormatter();
  if (entries.length === 0) {
    return <span className="text-muted-foreground">{t("rowIndexingCostNone")}</span>;
  }
  return (
    <span className="tabular-nums">
      {entries.map((entry) => formatCost(entry.amount, entry.currency, format)).join(" · ")}
    </span>
  );
}

function ReviewRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[140px_1fr] gap-3 py-2.5 first:pt-0 last:pb-0">
      <dt className="text-muted-foreground pt-px font-mono text-[10.5px] tracking-[0.08em] uppercase">
        {label}
      </dt>
      <dd className="min-w-0 leading-relaxed">{children}</dd>
    </div>
  );
}

function StepFooter({ onBack, children }: { onBack?: () => void; children?: React.ReactNode }) {
  const t = useTranslations("Services.builder");
  return (
    <div className="flex items-center justify-between gap-3">
      {onBack ? (
        <Button variant="ghost" onClick={onBack}>
          <ArrowLeft className="size-3.5" aria-hidden />
          {t("back")}
        </Button>
      ) : (
        <span />
      )}
      {children ?? <span />}
    </div>
  );
}

function PrereqCard({
  text,
  href,
  linkLabel,
  note,
}: {
  text: string;
  href: string | null;
  linkLabel: string;
  note: string | null;
}) {
  return (
    <Card className="border-warning/30 bg-warning-muted/40 grid gap-2 px-5 py-4">
      <div className="flex items-start gap-2.5">
        <Sparkles className="text-warning mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="grid gap-1 text-[13px] leading-relaxed">
          <span>{text}</span>
          {note ? <span className="text-muted-foreground text-[12px]">{note}</span> : null}
        </div>
      </div>
      {href ? (
        <Link
          href={href}
          className="text-brand inline-flex items-center gap-1 text-[12px] font-semibold underline-offset-4 hover:underline"
        >
          {linkLabel}
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      ) : null}
    </Card>
  );
}
