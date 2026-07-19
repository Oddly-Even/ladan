"use client";

/**
 * The resumable service builder — knowledge → behaviour → destination →
 * review/publish over one persisted draft. Every mutation is a server action
 * against the service aggregate, so leaving and returning resumes from the
 * same derived position. Destination selection lives in local state until
 * publish persists it as the channel's publication intent.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type FormEvent,
} from "react";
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
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Link, useRouter } from "@/i18n/navigation";
import {
  provisionServiceKnowledgeAction,
  publishServiceChannelAction,
  saveServiceSetupStateAction,
} from "@/app/actions/services";
import {
  listServiceDestinationsAction,
  listServiceUserSurfacesAction,
} from "@/app/actions/provisioning";
import { listOpenWebUiBaseModelsAction } from "@/app/actions/openwebui";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import type {
  ServicePublishDestination,
  ServiceSetupState,
  ServiceSetupStep,
} from "@/lib/schemas/service";
import { enabledGroups } from "@/lib/services/capability-groups";
import type { ServiceDocumentStats } from "@/lib/services/document-stats";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { CopyRow } from "@/components/ui/copy-row";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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

export type SetupKnowledge = ServiceKnowledgeFiles & { serviceCount: number };

/** Registry-derived integration option for the destination chooser. */
export type SetupIntegrationOption = {
  key: "eneo" | "openwebui";
  vendorLabel: string;
  hubHref: string;
  connections: { id: string; label: string }[];
};

type DestinationKind = "" | "direct_mcp" | "eneo" | "openwebui";

/** Flattened destination-choice state — one bag so handlers can persist next-values. */
type DestState = {
  kind: DestinationKind;
  eneoConnectionId: string;
  spaceId: string;
  spaceName: string | null;
  assistantId: string;
  assistantName: string | null;
  allowSpaceOnly: boolean;
  owuiConnectionId: string;
  owuiModelMode: "create" | "existing";
  owuiModelId: string;
  owuiModelName: string | null;
  owuiCreateName: string;
  owuiBaseModelId: string;
  acknowledged: boolean;
};

/** Slug-safe OpenWebUI preset id derived from the service slug. */
function owuiPresetId(serviceSlug: string): string {
  return `ladan-${serviceSlug}`;
}

/** Fold the flattened choice state into the publish destination union (null = incomplete). */
function buildDestination(s: DestState, serviceSlug: string): ServicePublishDestination | null {
  if (s.kind === "direct_mcp") return { kind: "direct_mcp" };
  if (s.kind === "eneo" && s.eneoConnectionId && s.spaceId) {
    return {
      kind: "integration",
      target: {
        type: "eneo",
        connectionId: s.eneoConnectionId,
        space: { mode: "existing", spaceId: s.spaceId },
        ...(s.assistantId
          ? { assistant: { mode: "existing" as const, assistantId: s.assistantId } }
          : {}),
      },
      presentation: {
        integrationLabel: "Eneo",
        destinationLabel: s.spaceName ?? s.spaceId,
        ...(s.assistantName ? { surfaceLabel: s.assistantName } : {}),
      },
      ...(s.allowSpaceOnly ? { allowTargetWithoutUserSurface: true as const } : {}),
    };
  }
  if (s.kind === "openwebui" && s.owuiConnectionId) {
    if (s.owuiModelMode === "existing" && s.owuiModelId) {
      return {
        kind: "integration",
        target: {
          type: "openwebui",
          connectionId: s.owuiConnectionId,
          model: { mode: "existing", modelId: s.owuiModelId },
        },
        presentation: {
          integrationLabel: "OpenWebUI",
          destinationLabel: s.owuiModelName ?? s.owuiModelId,
        },
      };
    }
    if (s.owuiModelMode === "create" && s.owuiCreateName.trim() && s.owuiBaseModelId) {
      return {
        kind: "integration",
        target: {
          type: "openwebui",
          connectionId: s.owuiConnectionId,
          model: {
            mode: "create",
            id: owuiPresetId(serviceSlug),
            name: s.owuiCreateName.trim(),
            baseModelId: s.owuiBaseModelId,
          },
        },
        presentation: { integrationLabel: "OpenWebUI", destinationLabel: s.owuiCreateName.trim() },
      };
    }
  }
  return null;
}

/** The eneo arm still lacks a user surface (assistant) without the explicit override. */
function destinationNeedsSurface(destination: ServicePublishDestination): boolean {
  return (
    destination.kind === "integration" &&
    destination.target.type === "eneo" &&
    destination.target.assistant === undefined &&
    destination.allowTargetWithoutUserSurface !== true
  );
}

type Props = {
  slug: string;
  name: string;
  purpose: string;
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
  /** Instance-wide disabled source types (admin setting) — hidden from the palette. */
  disabledSourceTypes: SourceTypeCardKey[];
  hasDefaultModel: boolean;
  /** Registry-driven destination options (one entry per integration with a service adapter). */
  integrations: SetupIntegrationOption[];
  canPublish: boolean;
  setupState: ServiceSetupState | null;
};

type StepId = ServiceSetupStep;
const STEPS: StepId[] = ["knowledge", "behavior", "destination", "review"];

export function SetupBuilder(props: Props) {
  const t = useTranslations("Services.builder");
  const router = useRouter();

  const persistedDraft = props.setupState?.publicationDraft;
  const persistedDestination = persistedDraft?.destination;
  const persistedTarget =
    persistedDestination?.kind === "integration" ? persistedDestination.target : null;
  const persistedEneo = persistedTarget?.type === "eneo" ? persistedTarget : null;
  const persistedOwui = persistedTarget?.type === "openwebui" ? persistedTarget : null;
  const persistedPresentation =
    persistedDestination?.kind === "integration" ? persistedDestination.presentation : null;
  const persistedSpaceId =
    persistedEneo?.space.mode === "existing" ? persistedEneo.space.spaceId : "";
  const persistedAck = persistedDraft?.accessAcknowledgedAt !== undefined;
  const persistedDestinationComplete =
    persistedAck &&
    persistedDestination !== undefined &&
    !destinationNeedsSurface(persistedDestination);
  const requestedStep = props.setupState?.step ?? "knowledge";
  const initialStep: StepId =
    props.knowledge.length === 0
      ? "knowledge"
      : requestedStep === "review" && !persistedDestinationComplete
        ? "destination"
        : requestedStep;
  const [step, setStep] = useState<StepId>(initialStep);

  const eneoConnections = props.integrations.find((i) => i.key === "eneo")?.connections ?? [];
  const owuiConnections = props.integrations.find((i) => i.key === "openwebui")?.connections ?? [];

  // Destination-choice state — persisted as the setup draft, committed at publish.
  const [dest, setDest] = useState<DestState>({
    kind:
      persistedDestination?.kind === "direct_mcp"
        ? "direct_mcp"
        : persistedEneo
          ? "eneo"
          : persistedOwui
            ? "openwebui"
            : "",
    eneoConnectionId:
      persistedEneo?.connectionId ??
      (eneoConnections.length === 1 ? (eneoConnections[0]?.id ?? "") : ""),
    spaceId: persistedSpaceId,
    spaceName: persistedEneo ? (persistedPresentation?.destinationLabel ?? null) : null,
    assistantId:
      persistedEneo?.assistant?.mode === "existing" ? persistedEneo.assistant.assistantId : "",
    assistantName: persistedEneo ? (persistedPresentation?.surfaceLabel ?? null) : null,
    allowSpaceOnly:
      persistedDestination?.kind === "integration" &&
      persistedDestination.allowTargetWithoutUserSurface === true,
    owuiConnectionId:
      persistedOwui?.connectionId ??
      (owuiConnections.length === 1 ? (owuiConnections[0]?.id ?? "") : ""),
    owuiModelMode: persistedOwui?.model.mode ?? "create",
    owuiModelId: persistedOwui?.model.mode === "existing" ? persistedOwui.model.modelId : "",
    owuiModelName: persistedOwui ? (persistedPresentation?.destinationLabel ?? null) : null,
    owuiCreateName: persistedOwui?.model.mode === "create" ? persistedOwui.model.name : props.name,
    owuiBaseModelId: persistedOwui?.model.mode === "create" ? persistedOwui.model.baseModelId : "",
    acknowledged: persistedAck,
  });

  // Picker option lists, fetched lazily per connection.
  const [spaces, setSpaces] = useState<{ id: string; name: string }[] | null>(null);
  const [assistants, setAssistants] = useState<{ id: string; name: string }[] | null>(null);
  const [owuiModels, setOwuiModels] = useState<{ id: string; name: string }[] | null>(null);
  const [owuiBaseModels, setOwuiBaseModels] = useState<{ id: string; name: string }[] | null>(null);

  const persistSetup = useCallback(
    async (nextStep: StepId, nextDest: DestState) => {
      const destination = buildDestination(nextDest, props.slug);
      await saveServiceSetupStateAction(props.slug, {
        step: nextStep,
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
  function updateDest(patch: Partial<DestState>, opts: { keepAck?: boolean } = {}) {
    const next: DestState = {
      ...dest,
      ...patch,
      acknowledged: opts.keepAck ? (patch.acknowledged ?? dest.acknowledged) : false,
    };
    setDest(next);
    void persistSetup(step, next);
  }

  function goToStep(next: StepId) {
    setStep(next);
    void persistSetup(next, dest);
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

  const tDestination = useTranslations("Services.builder.destination");
  // Async fetches only mutate state in .then — safe from any call site.
  const makeListFetcher = useCallback(
    (
      setList: (items: { id: string; name: string }[]) => void,
      load: () => Promise<
        { ok: true; items: { id: string; name: string }[] } | { ok: false; baseUrl: string }
      >,
    ) => {
      load()
        .then((result) => {
          if (result.ok) {
            setList(result.items);
          } else {
            setList([]);
            toast.error(tDestination("unreachable", { baseUrl: result.baseUrl }));
          }
        })
        .catch((error: unknown) => {
          setList([]);
          toast.error(error instanceof Error ? error.message : String(error));
        });
    },
    [tDestination],
  );
  const fetchSpaces = useCallback(
    (forConnectionId: string) =>
      makeListFetcher(setSpaces, () => listServiceDestinationsAction("eneo", forConnectionId)),
    [makeListFetcher],
  );
  const fetchAssistants = useCallback(
    (forConnectionId: string, forSpaceId: string) =>
      makeListFetcher(setAssistants, () =>
        listServiceUserSurfacesAction("eneo", forConnectionId, forSpaceId),
      ),
    [makeListFetcher],
  );
  const fetchOwuiModels = useCallback(
    (forConnectionId: string) =>
      makeListFetcher(setOwuiModels, () =>
        listServiceDestinationsAction("openwebui", forConnectionId),
      ),
    [makeListFetcher],
  );
  const fetchOwuiBaseModels = useCallback(
    (forConnectionId: string) =>
      makeListFetcher(setOwuiBaseModels, () => listOpenWebUiBaseModelsAction(forConnectionId)),
    [makeListFetcher],
  );

  // Event-driven selection: changing a choice resets what depends on it and
  // fetches the next level. A different destination also invalidates the
  // acknowledgment (inside updateDest).
  function selectKind(kind: DestinationKind) {
    updateDest({ kind });
    if (kind === "eneo" && dest.eneoConnectionId && spaces === null) {
      fetchSpaces(dest.eneoConnectionId);
    }
    if (kind === "openwebui" && dest.owuiConnectionId) {
      if (owuiModels === null) fetchOwuiModels(dest.owuiConnectionId);
      if (owuiBaseModels === null) fetchOwuiBaseModels(dest.owuiConnectionId);
    }
  }
  function selectEneoConnection(nextConnectionId: string) {
    setSpaces(null);
    setAssistants(null);
    updateDest({
      eneoConnectionId: nextConnectionId,
      spaceId: "",
      spaceName: null,
      assistantId: "",
      assistantName: null,
      allowSpaceOnly: false,
    });
    if (nextConnectionId) fetchSpaces(nextConnectionId);
  }
  function selectSpace(nextSpaceId: string) {
    setAssistants(null);
    updateDest({
      spaceId: nextSpaceId,
      spaceName: spaces?.find((space) => space.id === nextSpaceId)?.name ?? null,
      assistantId: "",
      assistantName: null,
      allowSpaceOnly: false,
    });
    if (dest.eneoConnectionId && nextSpaceId) fetchAssistants(dest.eneoConnectionId, nextSpaceId);
  }
  function selectAssistant(nextAssistantId: string) {
    updateDest({
      assistantId: nextAssistantId,
      assistantName:
        assistants?.find((assistant) => assistant.id === nextAssistantId)?.name ?? null,
      allowSpaceOnly: false,
    });
  }
  function selectSpaceOnly(nextAllowSpaceOnly: boolean) {
    updateDest({
      allowSpaceOnly: nextAllowSpaceOnly,
      ...(nextAllowSpaceOnly ? { assistantId: "", assistantName: null } : {}),
    });
  }
  function selectOwuiConnection(nextConnectionId: string) {
    setOwuiModels(null);
    setOwuiBaseModels(null);
    updateDest({
      owuiConnectionId: nextConnectionId,
      owuiModelId: "",
      owuiModelName: null,
      owuiBaseModelId: "",
    });
    if (nextConnectionId) {
      fetchOwuiModels(nextConnectionId);
      fetchOwuiBaseModels(nextConnectionId);
    }
  }

  // Resume: entering the destination step with a persisted choice needs its
  // option lists fetched once; a ref guards the one-shot kick.
  const kickedRef = useRef(false);
  useEffect(() => {
    if (kickedRef.current || step !== "destination") return;
    kickedRef.current = true;
    if (dest.kind === "eneo" && dest.eneoConnectionId) {
      if (spaces === null) fetchSpaces(dest.eneoConnectionId);
      if (dest.spaceId && assistants === null) {
        fetchAssistants(dest.eneoConnectionId, dest.spaceId);
      }
    }
    if (dest.kind === "openwebui" && dest.owuiConnectionId) {
      if (owuiModels === null) fetchOwuiModels(dest.owuiConnectionId);
      if (owuiBaseModels === null) fetchOwuiBaseModels(dest.owuiConnectionId);
    }
  }, [
    step,
    dest,
    spaces,
    assistants,
    owuiModels,
    owuiBaseModels,
    fetchSpaces,
    fetchAssistants,
    fetchOwuiModels,
    fetchOwuiBaseModels,
  ]);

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
  const destinationReady =
    destinationValue !== null && dest.acknowledged && !destinationNeedsSurface(destinationValue);
  const maxNavigable =
    props.knowledge.length === 0
      ? 1
      : step === "knowledge"
        ? 2
        : step === "behavior"
          ? 3
          : destinationReady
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
        subtitle={props.purpose}
      />

      <div className="grid items-start gap-8 lg:grid-cols-[250px_minmax(0,1fr)]">
        <div className="top-24 grid gap-4 lg:sticky">
          <WizardRail
            steps={stepItems}
            current={currentIndex + 1}
            maxNavigable={maxNavigable}
            onStepSelect={(value) => goToStep(STEPS[value - 1] ?? "knowledge")}
          />
          <p className="text-muted-foreground text-[11.5px] leading-relaxed">
            {t("draftPersists")}
          </p>
        </div>

        <div className="grid min-w-0 gap-4">
          {step === "knowledge" ? (
            <KnowledgeStep {...props} onContinue={() => goToStep("behavior")} />
          ) : null}
          {step === "behavior" ? (
            <BehaviorStep
              slug={props.slug}
              capabilities={props.capabilities}
              tabularSignalCount={props.tabularSignalCount}
              onBack={() => goToStep("knowledge")}
              onContinue={() => goToStep("destination")}
            />
          ) : null}
          {step === "destination" ? (
            <DestinationStep
              slug={props.slug}
              canPublish={props.canPublish}
              integrations={props.integrations}
              dest={dest}
              spaces={spaces}
              assistants={assistants}
              owuiModels={owuiModels}
              owuiBaseModels={owuiBaseModels}
              onSelectKind={selectKind}
              onEneoConnection={selectEneoConnection}
              onSpace={selectSpace}
              onAssistant={selectAssistant}
              onSpaceOnly={selectSpaceOnly}
              onOwuiConnection={selectOwuiConnection}
              onOwuiModelMode={(mode) => updateDest({ owuiModelMode: mode })}
              onOwuiModel={(id) =>
                updateDest({
                  owuiModelId: id,
                  owuiModelName: owuiModels?.find((m) => m.id === id)?.name ?? null,
                })
              }
              onOwuiBaseModel={(id) => updateDest({ owuiBaseModelId: id })}
              onOwuiCreateName={(name) => updateDest({ owuiCreateName: name })}
              onAcknowledge={(value) => updateDest({ acknowledged: value }, { keepAck: true })}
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
              onBack={() => goToStep("destination")}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Knowledge — dedicated space by default, uploads with confirmed classification
// ---------------------------------------------------------------------------

function KnowledgeStep(props: Props & { onContinue: () => void }) {
  const t = useTranslations("Services.builder.knowledge");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [reuseOpen, setReuseOpen] = useState(false);
  const [reuseId, setReuseId] = useState("");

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
            <p className="text-muted-foreground text-[12.5px] leading-relaxed">{t("createBody")}</p>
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
              className="text-muted-foreground hover:text-foreground text-[12.5px] underline underline-offset-4"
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
      <Card className="overflow-hidden px-0 py-0">
        <div className="grid gap-1 px-5 py-4">
          <h2 className="text-[15px] font-semibold">{t("workspaceTitle")}</h2>
          <p className="text-muted-foreground max-w-2xl text-[12.5px] leading-relaxed">
            {t("workspaceLede")}
          </p>
        </div>

        <section className="border-border-subtle grid gap-3 border-t px-5 py-4">
          <div className="grid gap-1">
            <div className="flex items-center gap-2">
              <Library className="text-muted-foreground size-4" strokeWidth={1.75} aria-hidden />
              <h3 className="text-[13.5px] font-semibold">{t("scopeTitle")}</h3>
            </div>
            <p className="text-muted-foreground text-[12px] leading-relaxed">
              {t("scopeLede", { count: props.knowledge.length })}
            </p>
          </div>
          <ServiceContentTargetControl service={props.slug} spaces={props.knowledge} showSingle />
          <Collapsible>
            <CollapsibleTrigger className="group text-foreground hover:text-brand inline-flex w-fit items-center gap-2 text-[12.5px] font-medium">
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
                  <span className="text-muted-foreground text-[11.5px]">
                    {t("spacesManageLede")}
                  </span>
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
                            <span className="text-muted-foreground text-[11.5px]">
                              {space.modelName
                                ? t("spaceMeta", { model: space.modelName })
                                : t("spaceMetaBare")}
                            </span>
                            <span className="text-border">·</span>
                            <span className="text-muted-foreground text-[11.5px]">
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
                <div className="text-muted-foreground bg-surface-2/45 border-border-subtle flex items-start gap-2 border-t px-3.5 py-2.5 text-[11.5px] leading-relaxed">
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
            <h3 className="text-[13.5px] font-semibold">{t("addTitle")}</h3>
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
              <h3 className="text-[13.5px] font-semibold">{t("connectedTitle")}</h3>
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
                <h4 className="text-muted-foreground font-mono text-[10px] tracking-[0.08em] uppercase">
                  {t("sourcesInventory")}
                </h4>
                {props.sources.length > 0 ? (
                  <ConnectedSourcesList sources={props.sources} />
                ) : (
                  <p className="text-muted-foreground border-border-subtle rounded-md border border-dashed px-3.5 py-4 text-[12px]">
                    {t("noConnectedSources")}
                  </p>
                )}
              </div>
              <div className="grid content-start gap-2">
                <h4 className="text-muted-foreground font-mono text-[10px] tracking-[0.08em] uppercase">
                  {t("documentsInventory")}
                </h4>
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
            <p className="text-muted-foreground bg-surface-2/45 border-border-subtle rounded-lg border border-dashed px-4 py-5 text-[12.5px] leading-relaxed">
              {t("connectedEmpty")}
            </p>
          )}
        </section>
      </Card>
      <StepFooter>
        <Button onClick={props.onContinue}>
          {t("continue")}
          <ArrowRight className="size-3.5" aria-hidden />
        </Button>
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
              <span className="text-muted-foreground font-mono text-[10px] tracking-[0.06em] uppercase">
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
        <p className="text-muted-foreground text-[12.5px] leading-relaxed">{t("lede")}</p>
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
  dest: DestState;
  spaces: { id: string; name: string }[] | null;
  assistants: { id: string; name: string }[] | null;
  owuiModels: { id: string; name: string }[] | null;
  owuiBaseModels: { id: string; name: string }[] | null;
  onSelectKind: (kind: DestinationKind) => void;
  onEneoConnection: (id: string) => void;
  onSpace: (id: string) => void;
  onAssistant: (id: string) => void;
  onSpaceOnly: (value: boolean) => void;
  onOwuiConnection: (id: string) => void;
  onOwuiModelMode: (mode: "create" | "existing") => void;
  onOwuiModel: (id: string) => void;
  onOwuiBaseModel: (id: string) => void;
  onOwuiCreateName: (name: string) => void;
  onAcknowledge: (value: boolean) => void;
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

  const ready =
    p.destinationValue !== null &&
    !destinationNeedsSurface(p.destinationValue) &&
    p.dest.acknowledged;
  const vendorKey =
    p.dest.kind === "direct_mcp" ? "directMcp" : p.dest.kind === "" ? null : p.dest.kind;

  return (
    <div className="grid gap-4">
      <Card className="grid gap-4 px-5 py-5">
        <div className="grid gap-1">
          <h2 className="text-[15px] font-semibold">{t("title")}</h2>
          <p className="text-muted-foreground text-[12.5px] leading-relaxed">{t("lede")}</p>
        </div>

        <div role="radiogroup" aria-label={t("title")} className="grid gap-2">
          <DestinationChoiceCard
            selected={p.dest.kind === "direct_mcp"}
            title={t("directMcp.title")}
            body={t("directMcp.body")}
            onSelect={() => p.onSelectKind("direct_mcp")}
          />
          {p.integrations.map((integration) => {
            const kind = integration.key;
            const selected = p.dest.kind === kind;
            const hasConnections = integration.connections.length > 0;
            return (
              <DestinationChoiceCard
                key={kind}
                selected={selected}
                disabled={!hasConnections}
                title={integration.vendorLabel}
                body={hasConnections ? t(`${kind}.body`) : t("notConfigured")}
                footer={
                  !hasConnections ? (
                    <Link
                      href={`${integration.hubHref}?next=${encodeURIComponent(`/services/${p.slug}/setup`)}`}
                      className="text-brand inline-flex items-center gap-1 text-[12.5px] font-semibold underline-offset-4 hover:underline"
                    >
                      {t("configureCta", { vendor: integration.vendorLabel })}
                      <ArrowRight className="size-3.5" aria-hidden />
                    </Link>
                  ) : null
                }
                onSelect={() => {
                  if (hasConnections) p.onSelectKind(kind);
                }}
              >
                {selected && hasConnections ? (
                  kind === "eneo" ? (
                    <EneoDestinationFields p={p} connections={integration.connections} />
                  ) : (
                    <OwuiDestinationFields p={p} connections={integration.connections} />
                  )
                ) : null}
              </DestinationChoiceCard>
            );
          })}
        </div>
      </Card>

      {p.destinationValue !== null && vendorKey !== null ? (
        <Card className="grid gap-3 px-5 py-4">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
            <p className="text-muted-foreground text-[12.5px] leading-relaxed">
              {t(`${vendorKey}.membershipNote`)}
            </p>
          </div>
          <label className="flex items-start gap-2.5 text-[12.5px] leading-relaxed">
            <Checkbox
              checked={p.dest.acknowledged}
              onCheckedChange={(v) => p.onAcknowledge(v === true)}
              className="mt-0.5"
            />
            {t(`${vendorKey}.acknowledgeLabel`)}
          </label>
        </Card>
      ) : null}

      <StepFooter onBack={p.onBack}>
        <Button onClick={p.onContinue} disabled={!ready}>
          {t("continue")}
          <ArrowRight className="size-3.5" aria-hidden />
        </Button>
      </StepFooter>
    </div>
  );
}

/** Radio card for the destination chooser; selected cards expand vendor fields. */
function DestinationChoiceCard({
  selected,
  disabled,
  title,
  body,
  footer,
  onSelect,
  children,
}: {
  selected: boolean;
  disabled?: boolean;
  title: string;
  body: string;
  footer?: React.ReactNode;
  onSelect: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "rounded-xl border transition-colors",
        selected
          ? "border-brand-ring bg-brand-muted/20"
          : disabled
            ? "border-border-subtle bg-surface-2/35"
            : "border-border hover:border-brand-ring",
      )}
    >
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        disabled={disabled}
        onClick={onSelect}
        className="flex w-full items-start gap-3 px-4 py-3 text-left"
      >
        <span
          aria-hidden
          className={cn(
            "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border",
            selected ? "border-brand" : "border-border-strong",
          )}
        >
          {selected ? <span className="bg-brand size-2 rounded-full" /> : null}
        </span>
        <span className="grid min-w-0 gap-0.5">
          <span className={cn("text-[13.5px] font-semibold", disabled && "text-muted-foreground")}>
            {title}
          </span>
          <span className="text-muted-foreground text-[12.5px] leading-relaxed">{body}</span>
        </span>
      </button>
      {footer ? <div className="px-4 pb-3 pl-11">{footer}</div> : null}
      {children ? (
        <div className="border-border-subtle grid gap-4 border-t px-4 py-4">{children}</div>
      ) : null}
    </div>
  );
}

function EneoDestinationFields({
  p,
  connections,
}: {
  p: DestinationStepProps;
  connections: { id: string; label: string }[];
}) {
  const t = useTranslations("Services.builder.destination.eneo");
  return (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor="dest-connection">{t("connectionLabel")}</Label>
        <Select value={p.dest.eneoConnectionId} onValueChange={(v) => p.onEneoConnection(v ?? "")}>
          <SelectTrigger id="dest-connection" className="w-full max-w-96">
            <SelectValue placeholder={t("connectionPlaceholder")}>
              {(v) => connections.find((c) => c.id === v)?.label ?? String(v)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {connections.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {p.dest.eneoConnectionId ? (
        <div className="grid gap-1.5">
          <Label htmlFor="dest-space">{t("spaceLabel")}</Label>
          {p.spaces === null ? (
            <LoadingLine label={t("loadingSpaces")} />
          ) : (
            <Select value={p.dest.spaceId} onValueChange={(v) => p.onSpace(v ?? "")}>
              <SelectTrigger id="dest-space" className="w-full max-w-96">
                <SelectValue placeholder={t("spacePlaceholder")}>
                  {(v) => p.spaces?.find((s) => s.id === v)?.name ?? String(v)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {p.spaces.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      ) : null}

      {p.dest.spaceId ? (
        <div className="grid gap-1.5">
          <Label htmlFor="dest-assistant">{t("assistantLabel")}</Label>
          {p.assistants === null ? (
            <LoadingLine label={t("loadingAssistants")} />
          ) : (
            <Select value={p.dest.assistantId} onValueChange={(v) => p.onAssistant(v ?? "")}>
              <SelectTrigger id="dest-assistant" className="w-full max-w-96">
                <SelectValue placeholder={t("assistantPlaceholder")}>
                  {(v) => p.assistants?.find((a) => a.id === v)?.name ?? String(v)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {p.assistants.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <p className="text-muted-foreground text-[11.5px]">{t("assistantHint")}</p>
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground w-fit text-[12px] underline underline-offset-4"
            onClick={() => p.onSpaceOnly(!p.dest.allowSpaceOnly)}
          >
            {p.dest.allowSpaceOnly ? t("spaceOnlyDisable") : t("spaceOnlyEnable")}
          </button>
          {p.dest.allowSpaceOnly ? (
            <p className="text-warning text-[12px] leading-relaxed">{t("spaceOnlyWarning")}</p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function OwuiDestinationFields({
  p,
  connections,
}: {
  p: DestinationStepProps;
  connections: { id: string; label: string }[];
}) {
  const t = useTranslations("Services.builder.destination.openwebui");
  // Commits on blur so typing doesn't spam persisted setup-state writes.
  const [nameDraft, setNameDraft] = useState(p.dest.owuiCreateName);
  return (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor="dest-owui-connection">{t("connectionLabel")}</Label>
        <Select value={p.dest.owuiConnectionId} onValueChange={(v) => p.onOwuiConnection(v ?? "")}>
          <SelectTrigger id="dest-owui-connection" className="w-full max-w-96">
            <SelectValue placeholder={t("connectionPlaceholder")}>
              {(v) => connections.find((c) => c.id === v)?.label ?? String(v)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {connections.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {p.dest.owuiConnectionId ? (
        <>
          <div className="flex flex-wrap gap-4 text-[12.5px]">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="owui-model-mode"
                checked={p.dest.owuiModelMode === "create"}
                onChange={() => p.onOwuiModelMode("create")}
              />
              {t("modelModeCreate")}
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="owui-model-mode"
                checked={p.dest.owuiModelMode === "existing"}
                onChange={() => p.onOwuiModelMode("existing")}
              />
              {t("modelModeExisting")}
            </label>
          </div>

          {p.dest.owuiModelMode === "create" ? (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="dest-owui-name">{t("modelNameLabel")}</Label>
                <Input
                  id="dest-owui-name"
                  className="w-full max-w-96"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.currentTarget.value)}
                  onBlur={() => {
                    if (nameDraft !== p.dest.owuiCreateName) p.onOwuiCreateName(nameDraft);
                  }}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="dest-owui-base">{t("baseModelLabel")}</Label>
                {p.owuiBaseModels === null ? (
                  <LoadingLine label={t("loadingBaseModels")} />
                ) : (
                  <Select
                    value={p.dest.owuiBaseModelId}
                    onValueChange={(v) => p.onOwuiBaseModel(v ?? "")}
                  >
                    <SelectTrigger id="dest-owui-base" className="w-full max-w-96">
                      <SelectValue placeholder={t("baseModelPlaceholder")}>
                        {(v) => p.owuiBaseModels?.find((m) => m.id === v)?.name ?? String(v)}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {p.owuiBaseModels.map((m) => (
                        <SelectItem key={m.id} value={m.id}>
                          {m.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            </>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="dest-owui-model">{t("modelLabel")}</Label>
              {p.owuiModels === null ? (
                <LoadingLine label={t("loadingModels")} />
              ) : (
                <Select value={p.dest.owuiModelId} onValueChange={(v) => p.onOwuiModel(v ?? "")}>
                  <SelectTrigger id="dest-owui-model" className="w-full max-w-96">
                    <SelectValue placeholder={t("modelPlaceholder")}>
                      {(v) => p.owuiModels?.find((m) => m.id === v)?.name ?? String(v)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {p.owuiModels.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          )}
        </>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Review & publish
// ---------------------------------------------------------------------------

function ReviewStep(
  props: Props & {
    destination: ServicePublishDestination | null;
    acknowledged: boolean;
    onBack: () => void;
  },
) {
  const t = useTranslations("Services.builder.review");
  const tGroups = useTranslations("Services.detail.behavior.group");
  const router = useRouter();
  const [publishing, setPublishing] = useState(false);
  const [credential, setCredential] = useState<{
    cleartext: string;
    endpoints: { slug: string; name: string; mcpUrl: string }[];
  } | null>(null);

  // Mirrors the server gate: indexed source documents and genuinely queued
  // uploads count as usable knowledge; a configured-but-empty source does not.
  const hasKnowledgeContent = props.documentStats.ready + props.documentStats.pending > 0;
  const readyToPublish =
    props.destination !== null &&
    props.acknowledged &&
    hasKnowledgeContent &&
    !destinationNeedsSurface(props.destination);

  const destinationLabel =
    props.destination === null
      ? null
      : props.destination.kind === "direct_mcp"
        ? t("rowDestinationDirectMcp")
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
          <p className="text-muted-foreground text-[12.5px] leading-relaxed">{t("lede")}</p>
        </div>
        <dl className="divide-border-subtle grid divide-y text-[13px]">
          <ReviewRow label={t("rowKnowledge")}>
            {props.knowledge.length > 0
              ? props.knowledge.map((k) => k.name).join(", ")
              : t("rowEmpty")}
          </ReviewRow>
          <ReviewRow label={t("rowDocuments")}>
            {props.documentStats.ready + props.documentStats.pending + props.documentStats.failed >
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
          <ReviewRow label={t("rowBehavior")}>
            {enabledGroups(props.capabilities)
              .map((group) => tGroups(group))
              .join(", ")}
          </ReviewRow>
          <ReviewRow label={t("rowDestination")}>{destinationLabel ?? t("rowEmpty")}</ReviewRow>
          <ReviewRow label={t("rowAccess")}>
            {props.destination ? t("rowAccessScope") : t("rowEmpty")}
          </ReviewRow>
        </dl>
        {!hasKnowledgeContent ? (
          <p className="text-warning flex items-start gap-1.5 text-[12.5px] leading-relaxed">
            <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {t("noDocumentsWarning")}
          </p>
        ) : null}
        <DatasetCapabilityHint
          slug={props.slug}
          capabilities={props.capabilities}
          count={props.tabularSignalCount}
          variant="warning"
        />
        <p className="text-muted-foreground text-[12.5px] leading-relaxed">{t("publishNote")}</p>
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

      <Dialog
        open={credential !== null}
        onOpenChange={(open) => {
          if (!open) closeCredential();
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("credentialTitle")}</DialogTitle>
            <DialogDescription>{t("credentialLede")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            {credential?.endpoints.map((endpoint) => (
              <CopyRow
                key={endpoint.slug}
                label={t("credentialEndpoint", { name: endpoint.name })}
                value={endpoint.mcpUrl}
                copyAria={t("credentialCopy")}
              />
            ))}
            <CopyRow
              label={t("credentialKey")}
              value={credential?.cleartext ?? null}
              copyAria={t("credentialCopy")}
            />
            <p className="text-warning text-[12px] leading-relaxed">{t("credentialShownOnce")}</p>
          </div>
          <div className="flex justify-end">
            <Button onClick={closeCredential}>{t("credentialDone")}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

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
          className="text-brand inline-flex items-center gap-1 text-[12.5px] font-semibold underline-offset-4 hover:underline"
        >
          {linkLabel}
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      ) : null}
    </Card>
  );
}

function LoadingLine({ label }: { label: string }) {
  return (
    <span className="text-muted-foreground inline-flex items-center gap-2 text-[12.5px]">
      <Loader2 className="size-3.5 animate-spin" aria-hidden />
      {label}
    </span>
  );
}
