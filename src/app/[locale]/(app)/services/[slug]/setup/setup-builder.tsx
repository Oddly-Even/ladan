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
  listProvisionableAssistantsAction,
  listProvisionableSpacesAction,
} from "@/app/actions/provisioning";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import type { ServiceSetupState, ServiceSetupStep } from "@/lib/schemas/service";
import { enabledGroups } from "@/lib/services/capability-groups";
import type { ServiceDocumentStats } from "@/lib/services/document-stats";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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
import { ServiceBehaviorSwitches } from "../_components/service-behavior-switches";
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

type Props = {
  slug: string;
  name: string;
  purpose: string;
  capabilities: Capability[];
  knowledge: SetupKnowledge[];
  documentStats: ServiceDocumentStats;
  /** Non-file sources (web/dataset/curated/push) across the declared spaces. */
  sourceCount: number;
  /** The same sources listed — so an attached website/dataset is visible here. */
  sources: {
    id: string;
    kind: "web" | "push" | "dataset" | "curated";
    name: string;
    collectionSlug: string;
    collectionName: string;
  }[];
  attachable: { id: string; name: string }[];
  hasDefaultModel: boolean;
  eneoConnections: { id: string; label: string }[];
  canPublish: boolean;
  setupState: ServiceSetupState | null;
};

type StepId = ServiceSetupStep;
const STEPS: StepId[] = ["knowledge", "behavior", "destination", "review"];

export function SetupBuilder(props: Props) {
  const t = useTranslations("Services.builder");
  const router = useRouter();

  const persistedDraft = props.setupState?.publicationDraft;
  const persistedTarget = persistedDraft?.target;
  const persistedEneo = persistedTarget?.type === "eneo" ? persistedTarget : null;
  const persistedSpaceId =
    persistedEneo?.space.mode === "existing" ? persistedEneo.space.spaceId : "";
  const persistedDestinationComplete =
    persistedSpaceId !== "" &&
    (persistedEneo?.assistant?.mode === "existing" ||
      persistedDraft?.allowTargetWithoutUserSurface === true) &&
    persistedDraft?.accessAcknowledgedAt !== undefined;
  const requestedStep = props.setupState?.step ?? "knowledge";
  const initialStep: StepId =
    props.knowledge.length === 0
      ? "knowledge"
      : requestedStep === "review" && !persistedDestinationComplete
        ? "destination"
        : requestedStep;
  const [step, setStep] = useState<StepId>(initialStep);

  // Destination state — persisted only at publish (as the channel's intent).
  const [connectionId, setConnectionId] = useState(
    persistedEneo?.connectionId ??
      (props.eneoConnections.length === 1 ? (props.eneoConnections[0]?.id ?? "") : ""),
  );
  const [spaces, setSpaces] = useState<{ id: string; name: string }[] | null>(null);
  const [spaceId, setSpaceId] = useState(persistedSpaceId);
  const [assistants, setAssistants] = useState<{ id: string; name: string }[] | null>(null);
  const [assistantId, setAssistantId] = useState(
    persistedEneo?.assistant?.mode === "existing" ? persistedEneo.assistant.assistantId : "",
  );
  const [acknowledged, setAcknowledged] = useState(
    persistedDraft?.accessAcknowledgedAt !== undefined,
  );
  const [allowSpaceOnly, setAllowSpaceOnly] = useState(
    persistedDraft?.allowTargetWithoutUserSurface === true,
  );

  const persistSetup = useCallback(
    async (
      nextStep: StepId,
      draft?: {
        connectionId: string;
        spaceId: string;
        spaceName: string | null;
        assistantId: string;
        assistantName: string | null;
        acknowledged: boolean;
        allowSpaceOnly: boolean;
      },
    ) => {
      const publicationDraft =
        draft?.connectionId && draft.spaceId
          ? {
              target: {
                type: "eneo" as const,
                connectionId: draft.connectionId,
                space: { mode: "existing" as const, spaceId: draft.spaceId },
                ...(draft.assistantId
                  ? {
                      assistant: {
                        mode: "existing" as const,
                        assistantId: draft.assistantId,
                      },
                    }
                  : {}),
              },
              presentation: {
                integrationLabel: "Eneo",
                destinationLabel: draft.spaceName ?? draft.spaceId,
                ...(draft.assistantName ? { surfaceLabel: draft.assistantName } : {}),
              },
              ...(draft.acknowledged
                ? {
                    accessAcknowledgedAt: new Date().toISOString(),
                    accessAcknowledgedBy: "operator",
                  }
                : {}),
              ...(draft.allowSpaceOnly ? { allowTargetWithoutUserSurface: true as const } : {}),
            }
          : undefined;
      await saveServiceSetupStateAction(props.slug, {
        step: nextStep,
        ...(publicationDraft ? { publicationDraft } : {}),
      });
    },
    [props.slug],
  );

  function goToStep(next: StepId) {
    setStep(next);
    void persistSetup(next, {
      connectionId,
      spaceId,
      spaceName,
      assistantId,
      assistantName,
      acknowledged,
      allowSpaceOnly,
    });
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
  const fetchSpaces = useCallback(
    (forConnectionId: string) => {
      listProvisionableSpacesAction(forConnectionId)
        .then((result) => {
          if (result.ok) {
            setSpaces(result.items);
          } else {
            setSpaces([]);
            toast.error(tDestination("unreachable", { baseUrl: result.baseUrl }));
          }
        })
        .catch((error: unknown) => {
          setSpaces([]);
          toast.error(error instanceof Error ? error.message : String(error));
        });
    },
    [tDestination],
  );
  const fetchAssistants = useCallback(
    (forConnectionId: string, forSpaceId: string) => {
      listProvisionableAssistantsAction(forConnectionId, forSpaceId)
        .then((result) => {
          if (result.ok) {
            setAssistants(result.items);
          } else {
            setAssistants([]);
            toast.error(tDestination("unreachable", { baseUrl: result.baseUrl }));
          }
        })
        .catch((error: unknown) => {
          setAssistants([]);
          toast.error(error instanceof Error ? error.message : String(error));
        });
    },
    [tDestination],
  );

  // Event-driven selection: changing a select resets what depends on it and
  // fetches the next level. A different destination also invalidates the
  // acknowledgment.
  function selectConnection(nextConnectionId: string) {
    setConnectionId(nextConnectionId);
    setSpaces(null);
    setSpaceId("");
    setAssistants(null);
    setAssistantId("");
    setAcknowledged(false);
    setAllowSpaceOnly(false);
    void persistSetup(step);
    if (nextConnectionId) fetchSpaces(nextConnectionId);
  }
  function selectSpace(nextSpaceId: string) {
    setSpaceId(nextSpaceId);
    setAssistants(null);
    setAssistantId("");
    setAcknowledged(false);
    setAllowSpaceOnly(false);
    const nextSpaceName = spaces?.find((space) => space.id === nextSpaceId)?.name ?? null;
    void persistSetup(step, {
      connectionId,
      spaceId: nextSpaceId,
      spaceName: nextSpaceName,
      assistantId: "",
      assistantName: null,
      acknowledged: false,
      allowSpaceOnly: false,
    });
    if (connectionId && nextSpaceId) fetchAssistants(connectionId, nextSpaceId);
  }
  function selectAssistant(nextAssistantId: string) {
    setAssistantId(nextAssistantId);
    setAcknowledged(false);
    setAllowSpaceOnly(false);
    void persistSetup(step, {
      connectionId,
      spaceId,
      spaceName,
      assistantId: nextAssistantId,
      assistantName:
        assistants?.find((assistant) => assistant.id === nextAssistantId)?.name ?? null,
      acknowledged: false,
      allowSpaceOnly: false,
    });
  }
  function selectSpaceOnly(nextAllowSpaceOnly: boolean) {
    setAllowSpaceOnly(nextAllowSpaceOnly);
    if (nextAllowSpaceOnly) setAssistantId("");
    setAcknowledged(false);
    void persistSetup(step, {
      connectionId,
      spaceId,
      spaceName,
      assistantId: nextAllowSpaceOnly ? "" : assistantId,
      assistantName: nextAllowSpaceOnly ? null : assistantName,
      acknowledged: false,
      allowSpaceOnly: nextAllowSpaceOnly,
    });
  }

  // The single-connection default needs its spaces fetched once on first render
  // of the destination step; a ref guards the one-shot kick.
  const kickedRef = useRef(false);
  useEffect(() => {
    if (kickedRef.current || step !== "destination" || !connectionId || spaces !== null) return;
    kickedRef.current = true;
    fetchSpaces(connectionId);
  }, [step, connectionId, spaces, fetchSpaces]);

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

  const connectionLabel = props.eneoConnections.find((c) => c.id === connectionId)?.label ?? null;
  const spaceName =
    spaces?.find((s) => s.id === spaceId)?.name ??
    (spaceId === persistedSpaceId ? (persistedDraft?.presentation.destinationLabel ?? null) : null);
  const assistantName =
    assistants?.find((a) => a.id === assistantId)?.name ??
    (assistantId !== "" &&
    persistedEneo?.assistant?.mode === "existing" &&
    assistantId === persistedEneo.assistant.assistantId
      ? (persistedDraft?.presentation.surfaceLabel ?? null)
      : null);
  const destinationChosen = connectionId !== "" && spaceId !== "";
  const destinationReady =
    destinationChosen && (assistantId !== "" || allowSpaceOnly) && acknowledged;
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
              onBack={() => goToStep("knowledge")}
              onContinue={() => goToStep("destination")}
            />
          ) : null}
          {step === "destination" ? (
            <DestinationStep
              t={t}
              slug={props.slug}
              canPublish={props.canPublish}
              connections={props.eneoConnections}
              connectionId={connectionId}
              onConnectionChange={selectConnection}
              spaces={spaces}
              spaceId={spaceId}
              onSpaceChange={selectSpace}
              assistants={assistants}
              assistantId={assistantId}
              onAssistantChange={selectAssistant}
              allowSpaceOnly={allowSpaceOnly}
              onAllowSpaceOnlyChange={selectSpaceOnly}
              acknowledged={acknowledged}
              onAcknowledgedChange={(value) => {
                setAcknowledged(value);
                void persistSetup("destination", {
                  connectionId,
                  spaceId,
                  spaceName,
                  assistantId,
                  assistantName,
                  acknowledged: value,
                  allowSpaceOnly,
                });
              }}
              connectionLabel={connectionLabel}
              spaceName={spaceName}
              assistantName={assistantName}
              onBack={() => goToStep("behavior")}
              onContinue={() => goToStep("review")}
            />
          ) : null}
          {step === "review" ? (
            <ReviewStep
              {...props}
              destination={
                destinationChosen
                  ? {
                      connectionId,
                      spaceId,
                      spaceName,
                      assistantId: assistantId || null,
                      assistantName,
                      connectionLabel,
                    }
                  : null
              }
              acknowledged={acknowledged}
              allowSpaceOnly={allowSpaceOnly}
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
        <ServiceKnowledgeSourcePreview />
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
  onBack,
  onContinue,
}: {
  slug: string;
  capabilities: Capability[];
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
// Destination — existing Eneo connection/space/assistant + acknowledgment
// ---------------------------------------------------------------------------

type DestinationStepProps = {
  t: ReturnType<typeof useTranslations<"Services.builder">>;
  slug: string;
  canPublish: boolean;
  connections: { id: string; label: string }[];
  connectionId: string;
  onConnectionChange: (id: string) => void;
  spaces: { id: string; name: string }[] | null;
  spaceId: string;
  onSpaceChange: (id: string) => void;
  assistants: { id: string; name: string }[] | null;
  assistantId: string;
  onAssistantChange: (id: string) => void;
  allowSpaceOnly: boolean;
  onAllowSpaceOnlyChange: (value: boolean) => void;
  acknowledged: boolean;
  onAcknowledgedChange: (v: boolean) => void;
  connectionLabel: string | null;
  spaceName: string | null;
  assistantName: string | null;
  onBack: () => void;
  onContinue: () => void;
};

function DestinationStep(p: DestinationStepProps) {
  const t = useTranslations("Services.builder.destination");

  if (p.connections.length === 0) {
    return (
      <div className="grid gap-4">
        <PrereqCard
          text={t("noConnection")}
          href={`/integrations?next=${encodeURIComponent(`/services/${p.slug}/setup`)}`}
          linkLabel={t("noConnectionCta")}
          note={t("draftSurvives")}
        />
        <StepFooter onBack={p.onBack} />
      </div>
    );
  }
  if (!p.canPublish) {
    return (
      <div className="grid gap-4">
        <PrereqCard text={t("noPermission")} href={null} linkLabel="" note={null} />
        <StepFooter onBack={p.onBack} />
      </div>
    );
  }

  const destinationChosen = p.connectionId !== "" && p.spaceId !== "";
  const userSurfaceChosen = p.assistantId !== "" || p.allowSpaceOnly;
  return (
    <div className="grid gap-4">
      <Card className="grid gap-4 px-5 py-5">
        <div className="grid gap-1">
          <h2 className="text-[15px] font-semibold">{t("title")}</h2>
          <p className="text-muted-foreground text-[12.5px] leading-relaxed">{t("lede")}</p>
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="dest-connection">{t("connectionLabel")}</Label>
          <Select value={p.connectionId} onValueChange={(v) => p.onConnectionChange(v ?? "")}>
            <SelectTrigger id="dest-connection" className="w-full max-w-96">
              <SelectValue placeholder={t("connectionPlaceholder")}>
                {(v) => p.connections.find((c) => c.id === v)?.label ?? String(v)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {p.connections.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {p.connectionId ? (
          <div className="grid gap-1.5">
            <Label htmlFor="dest-space">{t("spaceLabel")}</Label>
            {p.spaces === null ? (
              <LoadingLine label={t("loadingSpaces")} />
            ) : (
              <Select value={p.spaceId} onValueChange={(v) => p.onSpaceChange(v ?? "")}>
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

        {p.spaceId ? (
          <div className="grid gap-1.5">
            <Label htmlFor="dest-assistant">{t("assistantLabel")}</Label>
            {p.assistants === null ? (
              <LoadingLine label={t("loadingAssistants")} />
            ) : (
              <Select value={p.assistantId} onValueChange={(v) => p.onAssistantChange(v ?? "")}>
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
              onClick={() => p.onAllowSpaceOnlyChange(!p.allowSpaceOnly)}
            >
              {p.allowSpaceOnly ? t("spaceOnlyDisable") : t("spaceOnlyEnable")}
            </button>
            {p.allowSpaceOnly ? (
              <p className="text-warning text-[12px] leading-relaxed">{t("spaceOnlyWarning")}</p>
            ) : null}
          </div>
        ) : null}
      </Card>

      {destinationChosen ? (
        <Card className="grid gap-3 px-5 py-4">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
            <div className="grid gap-1">
              <span className="text-[13.5px] font-medium">
                {t("exactDestination", {
                  connection: p.connectionLabel ?? "",
                  space: p.spaceName ?? p.spaceId,
                })}
                {p.assistantName ? ` · ${p.assistantName}` : ""}
              </span>
              <p className="text-muted-foreground text-[12.5px] leading-relaxed">
                {t("membershipNote")}
              </p>
            </div>
          </div>
          <label className="flex items-start gap-2.5 text-[12.5px] leading-relaxed">
            <Checkbox
              checked={p.acknowledged}
              onCheckedChange={(v) => p.onAcknowledgedChange(v === true)}
              className="mt-0.5"
            />
            {t("acknowledgeLabel")}
          </label>
        </Card>
      ) : null}

      <StepFooter onBack={p.onBack}>
        <Button
          onClick={p.onContinue}
          disabled={!destinationChosen || !userSurfaceChosen || !p.acknowledged}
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
    destination: {
      connectionId: string;
      spaceId: string;
      spaceName: string | null;
      assistantId: string | null;
      assistantName: string | null;
      connectionLabel: string | null;
    } | null;
    acknowledged: boolean;
    allowSpaceOnly: boolean;
    onBack: () => void;
  },
) {
  const t = useTranslations("Services.builder.review");
  const tGroups = useTranslations("Services.detail.behavior.group");
  const router = useRouter();
  const [publishing, setPublishing] = useState(false);

  // Mirrors the server gate: indexed source documents and genuinely queued
  // uploads count as usable knowledge; a configured-but-empty source does not.
  const hasKnowledgeContent = props.documentStats.ready + props.documentStats.pending > 0;
  const readyToPublish =
    props.destination !== null &&
    props.acknowledged &&
    hasKnowledgeContent &&
    (props.destination.assistantId !== null || props.allowSpaceOnly);

  function publish() {
    const destination = props.destination;
    if (!destination || publishing) return;
    setPublishing(true);
    void (async () => {
      try {
        const detail = await publishServiceChannelAction(props.slug, {
          target: {
            type: "eneo",
            connectionId: destination.connectionId,
            space: { mode: "existing", spaceId: destination.spaceId },
            ...(destination.assistantId
              ? {
                  assistant: {
                    mode: "existing",
                    assistantId: destination.assistantId,
                  },
                }
              : {}),
          },
          presentation: {
            integrationLabel: "Eneo",
            destinationLabel: destination.spaceName ?? destination.spaceId,
            ...(destination.assistantName ? { surfaceLabel: destination.assistantName } : {}),
          },
          acknowledgeAccess: true,
          ...(props.allowSpaceOnly ? { allowTargetWithoutUserSurface: true } : {}),
        });
        const channel = detail.channels.find((c) => c.mode === "managed_integration");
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
          <ReviewRow label={t("rowDestination")}>
            {props.destination
              ? `${props.destination.connectionLabel ?? "Eneo"} · ${props.destination.spaceName ?? props.destination.spaceId}${props.destination.assistantName ? ` · ${props.destination.assistantName}` : ""}`
              : t("rowEmpty")}
          </ReviewRow>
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
