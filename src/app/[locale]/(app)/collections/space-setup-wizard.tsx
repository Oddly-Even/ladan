"use client";

/**
 * Goal-first space-setup wizard. The operator describes a purpose in plain
 * language; the helper model proposes existing spaces to reuse and a new space
 * with a recommended source set. Built on the shared step rail
 * (`_components/wizard.tsx`) so it matches the endpoint/grant create flows, but
 * with its own prominent header band (large display title + "Step X of N"
 * eyebrow) and a three-band content column (fixed header / scroll / footer).
 *
 * The flow forks on the space step: creating a new space walks goal → space →
 * sources → review (+ terminal "Klar"), while reusing existing spaces skips the
 * sources step entirely and lands on a single confirm screen — the rail
 * renumbers to match, so the operator sees the flow shorten when they pick a
 * match. Step 1's primary CTA runs the (async) suggestion; reaching later steps
 * implies a proposal exists. The review/confirm step applies directly, and both
 * modes render the outcome as the three-level chain (space → sources → chat) so
 * the operator can see what is being assembled at every altitude.
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  ArrowRight,
  Check,
  ChevronRight,
  CircleAlert,
  Database,
  ExternalLink,
  FileText,
  FileUp,
  Globe,
  Landmark,
  Layers,
  Loader2,
  MessagesSquare,
  Search,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Link } from "@/i18n/navigation";
import { WizardRail, type WizardStepItem } from "../_components/wizard";
import { ChainStrip, type ChainCellDef } from "../_components/chain-strip";
import { suggestSpaceSetupAction, applySpaceSetupAction } from "@/app/actions/space-setup";
import { attachServiceChannelAction, createServiceFromSetupAction } from "@/app/actions/services";
import {
  createApiKeyAction,
  addApiKeyCollectionsAction,
  listAttachableGrantsAction,
} from "@/app/actions/api-keys";
import { provisionGrantToTargetAction } from "@/app/actions/provisioning";
import type { GoalFunnelTarget } from "../_components/goal-funnel/goal-funnel-context";
import {
  ProvisionTargetFields,
  type ProvisionTarget,
} from "../api-keys/_components/provision-target-fields";
import { stashBearer } from "../api-keys/_components/bearer-handoff";
import type { HydratedSpaceSetupProposal } from "@/lib/commands/space-setup";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import type { ReachTargets } from "@/lib/commands/integrations";
import type { GoalExample } from "@/lib/goal-settings/types";
import { SetupIndexingStatus, type SetupSource } from "./_components/setup-indexing-status";
import { KoladaParams } from "../open-data/_components/dataset-params/kolada";
import { ScbParams } from "../open-data/_components/dataset-params/scb";
import { SocialstyrelsenParams } from "../open-data/_components/dataset-params/socialstyrelsen";
import type { DatasetParamsState } from "../open-data/_components/dataset-params/types";

type EmbeddingModelOption = { id: string; name: string; providerLabel: string };
type CompletionModelOption = { id: string; name: string; providerLabel: string };
/** Build steps by id — the rail renumbers from whichever flow is active. */
type StepId = "goal" | "space" | "capabilities" | "sources" | "review";
const NEW_FLOW: StepId[] = ["goal", "space", "capabilities", "sources", "review"];
/** Reuse installs nothing, so the sources step drops out — capabilities stays (it configures the reused space's endpoint). */
const REUSE_FLOW: StepId[] = ["goal", "space", "capabilities", "review"];

// Shared band layout for the content column (header / scroll / footer). Reused by
// both the build steps and the post-apply Expose phase so the two read as one shell.
const HEADER_BAND =
  "border-border flex flex-col gap-2 border-b px-5 py-5 pr-12 md:px-7 md:py-6 md:pr-12";
const SCROLL_BAND = "min-h-0 overflow-y-auto px-5 py-5 md:px-7 md:py-6";
const FOOTER_BAND =
  "bg-muted/50 border-border flex flex-col-reverse gap-2 border-t p-4 sm:flex-row";
const STEP_TITLE = "font-heading text-[28px] leading-[1.15] font-extrabold tracking-[-0.02em]";
const EYEBROW =
  "font-mono text-[10.5px] font-medium tracking-[0.07em] text-muted-foreground uppercase";

/**
 * The knowledge backing the package once assembled — one new space, or N reused
 * existing spaces. Carries the collection ids (for the grant scope at the expose
 * step), per-space endpoint slug, and the freshly-installed sources (for the
 * live indexing-status panel; empty when reusing existing spaces).
 */
type AppliedPackage = {
  spaces: { slug: string; name: string; mcpServerSlug: string }[];
  collectionIds: string[];
  sources: SetupSource[];
  /** Grant capability ceiling matching the operator's "what can this do?" picks. */
  capabilities: Capability[];
  /**
   * The service ("tjänst") declared for this package — the operator outcome the
   * wizard assembles. Null when the declaration failed (the knowledge still
   * built; the operator can create the service manually on /services). The
   * expose step attaches the minted grant to it as the first channel.
   */
  serviceSlug: string | null;
};

const DATASET_PARAMS = {
  kolada: KoladaParams,
  scb: ScbParams,
  socialstyrelsen: SocialstyrelsenParams,
} as const;

function groupByProvider<M extends { providerLabel: string }>(models: M[]): [string, M[]][] {
  const map = new Map<string, M[]>();
  for (const m of models) {
    const list = map.get(m.providerLabel) ?? [];
    list.push(m);
    map.set(m.providerLabel, list);
  }
  return Array.from(map.entries());
}

/** A 30px type-icon tile + title + muted sub-line, used for every source row. */
function SourceRow({
  checked,
  onToggle,
  icon,
  title,
  description,
}: {
  checked: boolean;
  onToggle: () => void;
  icon: React.ReactNode;
  title: string;
  description?: string;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-center gap-3 rounded-lg border p-3 transition-colors",
        checked ? "border-brand/40 bg-brand-muted/40" : "border-border bg-card hover:bg-surface-2",
      )}
    >
      <Checkbox checked={checked} onCheckedChange={onToggle} className="shrink-0" />
      <span className="bg-surface-2 border-border-subtle text-muted-foreground flex size-[30px] shrink-0 items-center justify-center rounded-md border">
        {icon}
      </span>
      <span className="grid min-w-0 gap-0.5">
        <span className="text-sm font-medium">{title}</span>
        {description ? (
          <span className="text-muted-foreground text-[13px] leading-snug">{description}</span>
        ) : null}
      </span>
    </label>
  );
}

/**
 * One level of the outcome chain on the review/confirm step — icon tile, level
 * eyebrow, plain-language content, connected to the next level by a vertical
 * line (the same visual grammar as the rail connector).
 */
function ChainLevel({
  icon,
  label,
  last = false,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  last?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="relative grid grid-cols-[auto_1fr] gap-x-3">
      {!last ? (
        <span
          aria-hidden
          className="bg-border absolute top-[34px] bottom-[-2px] left-[15px] w-[1.5px] -translate-x-1/2"
        />
      ) : null}
      <span className="bg-surface-2 border-border-subtle text-muted-foreground flex size-[30px] shrink-0 items-center justify-center rounded-md border">
        {icon}
      </span>
      <div className={cn("grid min-w-0 content-start gap-1 pt-0.5", !last && "pb-6")}>
        <div className={EYEBROW}>{label}</div>
        {children}
      </div>
    </div>
  );
}

/**
 * Collapsed-by-default technical detail under a chain level — plain Swedish
 * stays up top, the wiring (slugs, models, endpoints) is one disclosure away.
 */
function TechDetail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Collapsible className="pt-0.5">
      <CollapsibleTrigger className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs font-medium transition-colors [&[data-panel-open]>svg]:rotate-90">
        <ChevronRight className="size-3.5 transition-transform" />
        {label}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="border-border-subtle mt-2 grid gap-1.5 border-l-2 pl-3 text-[13px]">
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function SpaceSetupWizard({
  open,
  onOpenChange,
  availableModels,
  defaultEmbeddingModelId,
  completionModels = [],
  defaultCompletionModelId,
  reachTargets = { openwebui: [], eneo: [] },
  goalExamples,
  target = null,
}: {
  /** Controlled by the parent create menu — this dialog has no trigger of its own. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  availableModels: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
  /** Completion models for the capabilities step's uploaded-file chat-model picker. */
  completionModels?: CompletionModelOption[];
  defaultCompletionModelId?: string;
  /** Configured downstream chat integrations the new space can be exposed to (Reach step). */
  reachTargets?: ReachTargets;
  /** Operator-customizable step-1 starter chips (resolved override ?? coded defaults). */
  goalExamples: GoalExample[];
  /**
   * When launched from a grant's detail page, the grant to attach the assembled
   * knowledge to — the expose step preselects + locks it instead of minting a new
   * grant. Null for a generic launch (dashboard, ⌘K, create surfaces).
   */
  target?: GoalFunnelTarget | null;
}) {
  const router = useRouter();
  const t = useTranslations("SpaceSetup");
  const tCommon = useTranslations("Common");

  const [step, setStep] = useState<StepId>("goal");
  const [goal, setGoal] = useState("");
  const [suggestedGoal, setSuggestedGoal] = useState("");
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  /** Set once the knowledge is assembled — flips the dialog into the Expose + Test phase. */
  const [applied, setApplied] = useState<AppliedPackage | null>(null);

  const [proposal, setProposal] = useState<HydratedSpaceSetupProposal | null>(null);
  /**
   * Existing spaces the operator chose to reuse (use-as-is, never modified).
   * Non-empty ⇒ reuse mode: the new-space fields + Sources step are skipped and
   * the package is backed by exactly these spaces.
   */
  const [reuseSpaces, setReuseSpaces] = useState<{ slug: string; name: string }[]>([]);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [questions, setQuestions] = useState("");
  const [modelId, setModelId] = useState(defaultEmbeddingModelId ?? "");
  // Capabilities step — what the paired endpoint should expose beyond search.
  const [enableTabular, setEnableTabular] = useState(false);
  const [enableFileUpload, setEnableFileUpload] = useState(false);
  const [fileCompletionModelId, setFileCompletionModelId] = useState(
    defaultCompletionModelId ?? "",
  );
  const [selectedCatalog, setSelectedCatalog] = useState<Set<string>>(new Set());
  const [includeEservice, setIncludeEservice] = useState(false);
  const [selectedDatasets, setSelectedDatasets] = useState<Set<string>>(new Set());
  const [datasetParams, setDatasetParams] = useState<Record<string, DatasetParamsState>>({});

  function reset() {
    onOpenChange(false);
    setTimeout(() => {
      setStep("goal");
      setGoal("");
      setSuggestedGoal("");
      setProposal(null);
      setReuseSpaces([]);
      setName("");
      setSlug("");
      setDescription("");
      setQuestions("");
      setModelId(defaultEmbeddingModelId ?? "");
      setEnableTabular(false);
      setEnableFileUpload(false);
      setFileCompletionModelId(defaultCompletionModelId ?? "");
      setSelectedCatalog(new Set());
      setIncludeEservice(false);
      setSelectedDatasets(new Set());
      setDatasetParams({});
      setLoading(false);
      setApplying(false);
      setApplied(null);
    }, 200);
  }

  function applyProposal(p: HydratedSpaceSetupProposal) {
    setProposal(p);
    setReuseSpaces([]);
    setName(p.newSpace.name);
    setSlug(p.newSpace.slug);
    setDescription(p.newSpace.audienceDescription);
    setQuestions(p.newSpace.exampleQuestions.join("\n"));
    setSelectedCatalog(new Set(p.catalogEntries.map((c) => c.entryId)));
    setIncludeEservice(p.eservice !== null);
    setSelectedDatasets(new Set());
    setDatasetParams({});
  }

  // Goal → space: (re)run the suggestion only when the goal changed; otherwise
  // just advance so back-navigation doesn't clobber edits.
  async function suggestAndAdvance() {
    if (loading) return;
    if (proposal && goal.trim() === suggestedGoal) {
      setStep("space");
      return;
    }
    setLoading(true);
    try {
      const result = await suggestSpaceSetupAction({ goal });
      if (!result.ok) {
        toast.error(t("noHelperModel"));
        return;
      }
      applyProposal(result.proposal);
      setSuggestedGoal(goal.trim());
      setStep("space");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("suggestError"));
    } finally {
      setLoading(false);
    }
  }

  function toggle(set: Set<string>, id: string, setter: (s: Set<string>) => void) {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setter(next);
  }

  const isReuse = reuseSpaces.length > 0;
  const basicsValid = isReuse || (name.trim().length > 0 && slug.trim().length > 0);
  const incompleteDataset = [...selectedDatasets].some((id) => !datasetParams[id]?.complete);

  // The active flow. `isReuse` can only flip on the space step, which sits at the
  // same index in both flows, so the current step never dangles when it switches.
  const flow = isReuse ? REUSE_FLOW : NEW_FLOW;
  const stepIndex = flow.indexOf(step);

  /** Toggle an existing space in/out of the reuse set (use-as-is, multi-select). */
  function toggleReuse(space: { slug: string; name: string }) {
    setReuseSpaces((prev) =>
      prev.some((s) => s.slug === space.slug)
        ? prev.filter((s) => s.slug !== space.slug)
        : [...prev, space],
    );
  }

  function goNext() {
    if (step === "goal") return void suggestAndAdvance();
    if (step === "space" && !basicsValid) return;
    const next = flow[stepIndex + 1];
    if (next) setStep(next);
  }

  /**
   * Declare the wizard's outcome as a service (name + the goal as purpose +
   * the applied spaces as knowledge). Non-fatal by design: the knowledge is
   * already built, so a failed declaration downgrades to serviceSlug null and
   * the operator can create the service on /services instead.
   */
  async function declareService(
    serviceName: string,
    collectionIds: string[],
  ): Promise<string | null> {
    try {
      const service = await createServiceFromSetupAction({
        name: serviceName,
        purpose: goal.trim() || serviceName,
        audience: description.trim() || undefined,
        collectionIds,
      });
      return service.slug;
    } catch {
      return null;
    }
  }

  async function onApply() {
    if (!proposal || applying) return;
    setApplying(true);
    // The tool picks drive BOTH the paired endpoint's params (so tools
    // materialize) and the minted grant's ceiling — passed to every apply call.
    const capabilitiesPayload = {
      enableTabular,
      enableFileUpload,
      fileCompletionModelId: fileCompletionModelId || undefined,
    };
    try {
      if (isReuse) {
        // Reuse: use the selected existing spaces as-is (installs nothing), but
        // still apply the tool picks to each reused space's paired endpoint.
        const resolved = await Promise.all(
          reuseSpaces.map(async (sp) => {
            const r = await applySpaceSetupAction({
              reuseSlug: sp.slug,
              catalogEntryIds: [],
              eservice: null,
              datasets: [],
              runNow: false,
              capabilities: capabilitiesPayload,
            });
            return {
              slug: r.slug,
              name: sp.name,
              mcpServerSlug: r.mcpServerSlug,
              id: r.collectionId,
            };
          }),
        );
        // Reuse still declares a NEW service — the offering is new even when
        // the knowledge already exists. Named after the assistant's proposal.
        const reuseServiceSlug = await declareService(
          proposal.newSpace.name || reuseSpaces[0]!.name,
          resolved.map((r) => r.id),
        );
        setApplied({
          spaces: resolved.map(({ slug, name, mcpServerSlug }) => ({ slug, name, mcpServerSlug })),
          collectionIds: resolved.map((r) => r.id),
          // Reuse installs nothing — existing spaces are used as-is.
          sources: [],
          capabilities: grantCapabilities,
          serviceSlug: reuseServiceSlug,
        });
        return;
      }

      const exampleQuestions = questions
        .split("\n")
        .map((q) => q.trim())
        .filter(Boolean)
        .slice(0, 12);
      const datasets = [...selectedDatasets].flatMap((id) => {
        const entry = proposal.datasets.find((d) => d.entryId === id);
        const params = datasetParams[id];
        if (!entry || !params?.complete) return [];
        return [{ entryId: id, name: entry.label, ...params.payload }];
      });
      const result = await applySpaceSetupAction({
        newSpace: {
          slug,
          name,
          audienceDescription: description.trim() || undefined,
          exampleQuestions: exampleQuestions.length > 0 ? exampleQuestions : undefined,
        },
        embeddingModelId: modelId || undefined,
        catalogEntryIds: [...selectedCatalog],
        eservice: includeEservice && proposal.eservice ? proposal.eservice : null,
        datasets,
        runNow: true,
        capabilities: capabilitiesPayload,
      });
      toast.success(t("applySuccess", { count: result.installed.length }));
      const serviceSlug = await declareService(name, [result.collectionId]);
      // Don't navigate away — transition into the Expose + indexing phase so the
      // operator can expose the knowledge to a chat client and watch it index.
      router.refresh();
      setApplied({
        spaces: [{ slug: result.slug, name, mcpServerSlug: result.mcpServerSlug }],
        collectionIds: [result.collectionId],
        sources: result.installed.map((s) => ({
          sourceId: s.sourceId,
          kind: s.kind,
          title: s.title,
        })),
        capabilities: grantCapabilities,
        serviceSlug,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("applyError"));
    } finally {
      setApplying(false);
    }
  }

  /** Leave the post-apply phase: land on the primary space's page and close. */
  function finishToCollection() {
    if (applied?.spaces[0]) router.push(`/collections/${applied.spaces[0].slug}`);
    reset();
  }

  /** Leave the post-apply phase toward an explicit destination (grant page, Översikt). */
  function exitTo(path: string) {
    router.push(path);
    reset();
  }

  // Total sources the review counts / the rail summarizes once chosen.
  const selectedSourceCount =
    selectedCatalog.size + (includeEservice ? 1 : 0) + selectedDatasets.size;
  const selectedSourceTitles = proposal
    ? [
        ...proposal.catalogEntries
          .filter((c) => selectedCatalog.has(c.entryId))
          .map((c) => c.label),
        ...(includeEservice && proposal.eservice
          ? [t("eserviceLabel", { name: proposal.eservice.municipalityName })]
          : []),
        ...proposal.datasets.filter((d) => selectedDatasets.has(d.entryId)).map((d) => d.label),
      ]
    : [];
  const selectedModelName = availableModels.find((m) => m.id === modelId)?.name;

  const stepTitles: Record<StepId, string> = {
    goal: t("goalStepTitle"),
    space: t("spaceStepTitle"),
    capabilities: t("capabilitiesStepTitle"),
    sources: t("sourcesStepTitle"),
    review: isReuse ? t("confirmStepTitle") : t("reviewStepTitle"),
  };

  // The grant ceiling that matches the operator's tool picks — "knowledge"
  // (search) is always granted; datasets/file-upload add their bundles. Written
  // to BOTH the paired endpoint (so tools materialize) and the minted grant (so
  // it reflects exactly what was chosen).
  const grantCapabilities: Capability[] = [
    "knowledge",
    ...(enableTabular ? (["tabular"] as Capability[]) : []),
    ...(enableFileUpload ? (["file_workbench"] as Capability[]) : []),
  ];
  const noCompletionModel = completionModels.length === 0;

  /** Truncate a decided value so the rail description stays a compact summary. */
  function excerpt(s: string, max = 56) {
    const v = s.trim();
    return v.length > max ? `${v.slice(0, max - 1).trimEnd()}…` : v;
  }

  /**
   * The rail doubles as the running outcome summary: once a step is decided its
   * static hint swaps for the actual value (goal excerpt, space names, source
   * count), so the chain fills in as the operator walks it.
   */
  function railDescription(id: StepId): string {
    const decided = applied !== null || stepIndex > flow.indexOf(id);
    switch (id) {
      case "goal":
        return decided && suggestedGoal ? excerpt(suggestedGoal) : t("goalStepShort");
      case "space":
        if (isReuse) return excerpt(reuseSpaces.map((s) => s.name).join(", "));
        return decided && name.trim() ? excerpt(name) : t("spaceStepShort");
      case "capabilities":
        return decided
          ? t("capabilities.railPicked", {
              count: 1 + (enableTabular ? 1 : 0) + (enableFileUpload ? 1 : 0),
            })
          : t("capabilitiesStepShort");
      case "sources":
        return decided
          ? t("chain.sourcesPicked", { count: selectedSourceCount })
          : t("sourcesStepShort");
      case "review":
        return isReuse ? t("confirmStepShort") : t("reviewStepShort");
    }
  }

  const railSteps: WizardStepItem[] = [
    ...flow.map((id, i) => ({
      value: i + 1,
      title: stepTitles[id],
      description: railDescription(id),
    })),
    { value: flow.length + 1, title: t("reachStepTitle"), description: t("reachStepShort") },
  ];

  const stepHeader: Record<StepId, { title: string; description: string }> = {
    goal: { title: stepTitles.goal, description: t("goalDescription") },
    space: { title: stepTitles.space, description: t("spaceDescription") },
    capabilities: {
      title: stepTitles.capabilities,
      description: t("capabilitiesDescription"),
    },
    sources: { title: stepTitles.sources, description: t("sourcesDescription") },
    review: {
      title: stepTitles.review,
      description: isReuse ? t("confirmDescription") : t("reviewDescription"),
    },
  };

  // Step 3 selectable sources (catalog presets + the e-service portal). Datasets
  // are excluded — they each need provider parameters, so they live in their own
  // section and aren't covered by the select-all toggle / count.
  const catalogTotal = proposal ? proposal.catalogEntries.length + (proposal.eservice ? 1 : 0) : 0;
  const catalogSelected = selectedCatalog.size + (includeEservice ? 1 : 0);
  const allSourcesSelected = catalogTotal > 0 && catalogSelected === catalogTotal;
  function toggleAllSources() {
    if (!proposal) return;
    if (allSourcesSelected) {
      setSelectedCatalog(new Set());
      setIncludeEservice(false);
    } else {
      setSelectedCatalog(new Set(proposal.catalogEntries.map((c) => c.entryId)));
      setIncludeEservice(proposal.eservice !== null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : reset())}>
      <DialogContent className="flex h-[min(90vh,760px)] max-h-[90vh] flex-col overflow-hidden p-0 sm:max-w-3xl">
        <div className="grid min-h-0 flex-1 md:grid-cols-[240px_minmax(0,1fr)]">
          <aside className="bg-surface-2/55 border-border flex min-h-0 flex-col gap-5 border-b p-5 md:border-r md:border-b-0">
            <div className="grid gap-2 pr-8 md:pr-0">
              <div className="bg-background ring-border flex size-9 items-center justify-center rounded-lg ring-1">
                <Sparkles className="text-brand size-4" />
              </div>
              <div className="grid gap-1">
                <div className="font-heading text-base leading-tight font-medium">{t("title")}</div>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  {t("createSubtitle")}
                </p>
              </div>
            </div>
            <WizardRail
              steps={railSteps}
              current={applied ? flow.length + 1 : stepIndex + 1}
              // Locked once the package is created — the chain can't be unwound.
              onStepSelect={
                applied
                  ? () => {}
                  : (s) => {
                      const target = flow[s - 1];
                      if (target) setStep(target);
                    }
              }
            />
          </aside>

          <div className="grid min-h-0 grid-rows-[auto_1fr_auto]">
            {applied ? (
              <ExposeAndIndexPhase
                applied={applied}
                reachTargets={reachTargets}
                presetGrant={target}
                stepTotal={flow.length + 1}
                onDone={finishToCollection}
                onExit={exitTo}
              />
            ) : (
              <>
                <div className={HEADER_BAND}>
                  <div className="flex items-start justify-between gap-4">
                    <DialogTitle className={STEP_TITLE}>{stepHeader[step].title}</DialogTitle>
                    <span className="text-muted-foreground mt-2 font-mono text-[11px] tracking-[0.12em] whitespace-nowrap uppercase">
                      {t("stepIndicator", { current: stepIndex + 1, total: flow.length })}
                    </span>
                  </div>
                  <DialogDescription className="text-[14px] leading-[1.55]">
                    {stepHeader[step].description}
                  </DialogDescription>
                </div>

                <div className={SCROLL_BAND}>
                  {step === "goal" ? (
                    <div className="grid gap-6">
                      <div className="grid gap-1.5">
                        <Label htmlFor="ss-goal">{t("goalLabel")}</Label>
                        <Textarea
                          id="ss-goal"
                          autoFocus
                          rows={5}
                          minLength={10}
                          placeholder={t("goalPlaceholder")}
                          value={goal}
                          onChange={(e) => setGoal(e.target.value)}
                        />
                        <p className="text-muted-foreground text-xs">{t("goalHint")}</p>
                      </div>
                      {goalExamples.length > 0 ? (
                        <div className="grid gap-2.5">
                          <div className={EYEBROW}>{t("goalExamplesLabel")}</div>
                          <div className="flex flex-wrap gap-2">
                            {goalExamples.map((ex) => (
                              <button
                                key={ex.label}
                                type="button"
                                onClick={() => setGoal(ex.value)}
                                className="border-border bg-card text-fg-2 hover:border-border-strong hover:bg-surface-2 hover:text-foreground rounded-full border px-3.5 py-1.5 text-[13px] transition-colors"
                              >
                                {ex.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {step === "space" && proposal ? (
                    <div className="grid gap-5">
                      {proposal.existingMatches.length > 0 && (
                        <div className="grid gap-2.5">
                          <div className={EYEBROW}>
                            {t("reuseSectionHeading")} · {proposal.existingMatches.length}
                          </div>
                          <div className="grid gap-2">
                            {proposal.existingMatches.map((m) => {
                              const selected = reuseSpaces.some((s) => s.slug === m.slug);
                              const strong = m.relevance === "strong";
                              return (
                                <div
                                  key={m.slug}
                                  className={cn(
                                    "flex items-start justify-between gap-3 rounded-lg border p-3",
                                    strong
                                      ? "border-success/25 bg-success-muted/40"
                                      : "border-warning/25 bg-warning-muted/40",
                                  )}
                                >
                                  <div className="flex min-w-0 items-start gap-3">
                                    <Badge
                                      variant={strong ? "success" : "warning"}
                                      className="mt-0.5 shrink-0"
                                    >
                                      {t(`relevance.${m.relevance}`)}
                                    </Badge>
                                    <div className="grid min-w-0 gap-1">
                                      <span className="flex items-center gap-1.5">
                                        <span className="font-medium">{m.name}</span>
                                        <Link
                                          href={`/collections/${m.slug}`}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          aria-label={t("openExisting")}
                                          className="text-muted-foreground hover:text-foreground"
                                        >
                                          <ExternalLink className="size-3.5" />
                                        </Link>
                                      </span>
                                      <span className="text-muted-foreground text-sm leading-snug">
                                        {m.reason}
                                      </span>
                                    </div>
                                  </div>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant={selected ? "secondary" : "outline"}
                                    aria-pressed={selected}
                                    className="shrink-0"
                                    onClick={() => toggleReuse({ slug: m.slug, name: m.name })}
                                  >
                                    {selected ? <Check className="size-4" /> : null}
                                    {t("useThisSpace")}
                                  </Button>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {isReuse ? (
                        <div className="border-border bg-card flex items-center justify-between gap-3 rounded-lg border p-3">
                          <div className="grid min-w-0 gap-0.5 text-sm">
                            <span className="font-medium break-words">
                              {reuseSpaces.map((s) => s.name).join(", ")}
                            </span>
                            <span className="text-muted-foreground">
                              {t("reusingLabel", { count: reuseSpaces.length })}
                            </span>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="shrink-0"
                            onClick={() => setReuseSpaces([])}
                          >
                            {t("createNewInstead")}
                          </Button>
                        </div>
                      ) : (
                        <>
                          {proposal.existingMatches.length > 0 && (
                            <div className="flex items-center gap-3">
                              <span className="bg-border h-px flex-1" />
                              <span className="text-muted-foreground text-xs">
                                {t("newSectionDivider")}
                              </span>
                              <span className="bg-border h-px flex-1" />
                            </div>
                          )}
                          <div className="grid gap-1.5">
                            <Label htmlFor="ss-name">{t("nameLabel")}</Label>
                            <Input
                              id="ss-name"
                              value={name}
                              onChange={(e) => setName(e.target.value)}
                            />
                          </div>
                          <div className="grid gap-1.5">
                            <Label htmlFor="ss-slug">{t("slugLabel")}</Label>
                            <Input
                              id="ss-slug"
                              className="font-mono"
                              pattern="^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$"
                              value={slug}
                              onChange={(e) => setSlug(e.target.value)}
                            />
                          </div>
                          <div className="grid gap-1.5">
                            <Label htmlFor="ss-desc">{t("descriptionLabel")}</Label>
                            <Textarea
                              id="ss-desc"
                              rows={2}
                              value={description}
                              onChange={(e) => setDescription(e.target.value)}
                            />
                          </div>
                          <div className="grid gap-1.5">
                            <Label htmlFor="ss-questions">{t("questionsLabel")}</Label>
                            <Textarea
                              id="ss-questions"
                              rows={3}
                              value={questions}
                              onChange={(e) => setQuestions(e.target.value)}
                            />
                            <p className="text-muted-foreground text-xs">{t("questionsHint")}</p>
                          </div>
                          <div className="grid gap-1.5">
                            <Label htmlFor="ss-model">{t("modelLabel")}</Label>
                            <Select value={modelId} onValueChange={(v) => v && setModelId(v)}>
                              <SelectTrigger
                                id="ss-model"
                                className="w-full min-w-0 overflow-hidden"
                              >
                                <SelectValue placeholder={t("modelPlaceholder")}>
                                  {(value: unknown) =>
                                    availableModels.find((m) => m.id === value)?.name ??
                                    t("modelPlaceholder")
                                  }
                                </SelectValue>
                              </SelectTrigger>
                              <SelectContent>
                                {groupByProvider(availableModels).map(([provider, models]) => (
                                  <SelectGroup key={provider}>
                                    <SelectLabel>{provider}</SelectLabel>
                                    {models.map((m) => (
                                      <SelectItem key={m.id} value={m.id}>
                                        {m.name}
                                      </SelectItem>
                                    ))}
                                  </SelectGroup>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        </>
                      )}
                    </div>
                  ) : null}

                  {step === "capabilities" ? (
                    <div className="grid gap-3">
                      {/* Search is the always-on baseline the paired endpoint
                          exposes — shown checked+locked so the operator sees the
                          floor before the opt-ins. */}
                      <div className="border-border bg-card flex items-center gap-3 rounded-lg border p-3 opacity-90">
                        <Checkbox checked disabled className="shrink-0" />
                        <span className="bg-surface-2 border-border-subtle text-muted-foreground flex size-[30px] shrink-0 items-center justify-center rounded-md border">
                          <Search className="size-4" />
                        </span>
                        <span className="grid min-w-0 gap-0.5">
                          <span className="text-sm font-medium">
                            {t("capabilities.searchTitle")}
                          </span>
                          <span className="text-muted-foreground text-[13px] leading-snug">
                            {t("capabilities.searchDesc")}
                          </span>
                        </span>
                      </div>

                      <SourceRow
                        checked={enableTabular}
                        onToggle={() => setEnableTabular((v) => !v)}
                        icon={<Database className="size-4" />}
                        title={t("capabilities.tabularTitle")}
                        description={t("capabilities.tabularDesc")}
                      />

                      <div
                        className={cn(
                          "rounded-lg border transition-colors",
                          enableFileUpload
                            ? "border-brand/40 bg-brand-muted/40"
                            : "border-border bg-card",
                        )}
                      >
                        <label
                          className={cn(
                            "flex items-center gap-3 p-3",
                            noCompletionModel ? "cursor-not-allowed opacity-60" : "cursor-pointer",
                          )}
                        >
                          <Checkbox
                            checked={enableFileUpload}
                            disabled={noCompletionModel}
                            onCheckedChange={() =>
                              !noCompletionModel && setEnableFileUpload((v) => !v)
                            }
                            className="shrink-0"
                          />
                          <span className="bg-surface-2 border-border-subtle text-muted-foreground flex size-[30px] shrink-0 items-center justify-center rounded-md border">
                            <FileUp className="size-4" />
                          </span>
                          <span className="grid min-w-0 gap-0.5">
                            <span className="text-sm font-medium">
                              {t("capabilities.fileUploadTitle")}
                            </span>
                            <span className="text-muted-foreground text-[13px] leading-snug">
                              {noCompletionModel
                                ? t("capabilities.noCompletionModel")
                                : t("capabilities.fileUploadDesc")}
                            </span>
                          </span>
                        </label>
                        {enableFileUpload && !noCompletionModel ? (
                          <div className="border-border/60 mx-3 mb-3 grid gap-1.5 border-t pt-3">
                            <Label htmlFor="ss-file-model">
                              {t("capabilities.fileModelLabel")}
                            </Label>
                            <Select
                              value={fileCompletionModelId}
                              onValueChange={(v) => v && setFileCompletionModelId(v)}
                            >
                              <SelectTrigger
                                id="ss-file-model"
                                className="w-full min-w-0 overflow-hidden"
                              >
                                <SelectValue placeholder={t("capabilities.fileModelPlaceholder")}>
                                  {(value: unknown) =>
                                    completionModels.find((m) => m.id === value)?.name ??
                                    t("capabilities.fileModelPlaceholder")
                                  }
                                </SelectValue>
                              </SelectTrigger>
                              <SelectContent>
                                {groupByProvider(completionModels).map(([provider, models]) => (
                                  <SelectGroup key={provider}>
                                    <SelectLabel>{provider}</SelectLabel>
                                    {models.map((m) => (
                                      <SelectItem key={m.id} value={m.id}>
                                        {m.name}
                                      </SelectItem>
                                    ))}
                                  </SelectGroup>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {/* Reuse never reaches this step — REUSE_FLOW has no "sources". */}
                  {step === "sources" && proposal ? (
                    <div className="grid gap-5">
                      {proposal.catalogEntries.length === 0 &&
                      !proposal.eservice &&
                      proposal.datasets.length === 0 ? (
                        <p className="text-muted-foreground text-sm">{t("sourcesEmpty")}</p>
                      ) : null}

                      {(proposal.catalogEntries.length > 0 || proposal.eservice) && (
                        <div className="grid gap-2.5">
                          <div className="flex items-center justify-between gap-3">
                            <div className={EYEBROW}>{t("sourcesHeading")}</div>
                            {catalogTotal > 1 ? (
                              <button
                                type="button"
                                onClick={toggleAllSources}
                                className="text-brand text-[13px] font-medium underline-offset-4 hover:underline"
                              >
                                {allSourcesSelected
                                  ? t("sourcesDeselectAll")
                                  : t("sourcesSelectAll")}
                              </button>
                            ) : null}
                          </div>
                          <div className="grid gap-2">
                            {proposal.catalogEntries.map((c) => (
                              <SourceRow
                                key={c.entryId}
                                checked={selectedCatalog.has(c.entryId)}
                                onToggle={() =>
                                  toggle(selectedCatalog, c.entryId, setSelectedCatalog)
                                }
                                icon={
                                  c.kind === "feed" ? (
                                    <FileText className="size-4" />
                                  ) : (
                                    <Globe className="size-4" />
                                  )
                                }
                                title={c.label}
                                description={c.reason}
                              />
                            ))}
                            {proposal.eservice && (
                              <SourceRow
                                checked={includeEservice}
                                onToggle={() => setIncludeEservice((v) => !v)}
                                icon={<Landmark className="size-4" />}
                                title={t("eserviceLabel", {
                                  name: proposal.eservice.municipalityName,
                                })}
                                description={proposal.eservice.url}
                              />
                            )}
                          </div>
                          {catalogTotal > 0 ? (
                            <p className="text-muted-foreground text-xs">
                              {t("sourcesSelectedCount", {
                                count: catalogSelected,
                                total: catalogTotal,
                              })}
                            </p>
                          ) : null}
                        </div>
                      )}

                      {proposal.datasets.length > 0 && (
                        <div className="grid gap-2.5">
                          <div className="grid gap-1">
                            <div className={EYEBROW}>{t("datasetsHeading")}</div>
                            <p className="text-muted-foreground text-xs">{t("datasetsHint")}</p>
                          </div>
                          <div className="grid gap-2">
                            {proposal.datasets.map((d) => {
                              const Params = DATASET_PARAMS[d.providerId];
                              const checked = selectedDatasets.has(d.entryId);
                              return (
                                <div
                                  key={d.entryId}
                                  className={cn(
                                    "rounded-lg border transition-colors",
                                    checked
                                      ? "border-brand/40 bg-brand-muted/40"
                                      : "border-border bg-card",
                                  )}
                                >
                                  <label className="flex cursor-pointer items-center gap-3 p-3">
                                    <Checkbox
                                      checked={checked}
                                      onCheckedChange={() =>
                                        toggle(selectedDatasets, d.entryId, setSelectedDatasets)
                                      }
                                      className="shrink-0"
                                    />
                                    <span className="bg-surface-2 border-border-subtle text-muted-foreground flex size-[30px] shrink-0 items-center justify-center rounded-md border">
                                      <Database className="size-4" />
                                    </span>
                                    <span className="grid min-w-0 gap-0.5">
                                      <span className="text-sm font-medium">{d.label}</span>
                                      <span className="text-muted-foreground text-[13px] leading-snug">
                                        {d.reason}
                                      </span>
                                    </span>
                                  </label>
                                  {checked && (
                                    <div className="border-border/60 mx-3 mb-3 grid gap-3 border-t pt-3">
                                      <Params
                                        open={open}
                                        onChange={(state) =>
                                          setDatasetParams((prev) => ({
                                            ...prev,
                                            [d.entryId]: state,
                                          }))
                                        }
                                      />
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : null}

                  {step === "review" && proposal ? (
                    <div className="grid gap-5">
                      {/* The outcome as the chain the intro promises: space → sources →
                          chat. Plain language up top, wiring behind a disclosure. */}
                      <div className="border-border bg-card rounded-xl border p-4 md:p-5">
                        <ChainLevel
                          icon={<Layers className="size-4" />}
                          label={t("chain.spaceLevel")}
                        >
                          <div className="text-sm font-medium break-words">
                            {isReuse
                              ? reuseSpaces.map((s) => s.name).join(", ")
                              : name.trim() || "—"}
                          </div>
                          <p className="text-muted-foreground text-[13px] leading-snug">
                            {isReuse
                              ? t("chain.spaceReuseLine", { count: reuseSpaces.length })
                              : description.trim() || t("chain.spaceNewLine")}
                          </p>
                          <TechDetail label={t("chain.technicalToggle")}>
                            <div className="flex flex-wrap gap-x-2">
                              <span className="text-muted-foreground">{t("slugLabel")}</span>
                              <span className="font-mono">
                                {isReuse
                                  ? reuseSpaces.map((s) => s.slug).join(", ")
                                  : slug.trim() || "—"}
                              </span>
                            </div>
                            {!isReuse && selectedModelName ? (
                              <div className="flex flex-wrap gap-x-2">
                                <span className="text-muted-foreground">{t("modelLabel")}</span>
                                <span>{selectedModelName}</span>
                              </div>
                            ) : null}
                            <p className="text-muted-foreground">
                              {isReuse ? t("chain.endpointNoteReuse") : t("chain.endpointNoteNew")}
                            </p>
                          </TechDetail>
                        </ChainLevel>

                        <ChainLevel
                          icon={<FileText className="size-4" />}
                          label={t("chain.sourcesLevel")}
                        >
                          {isReuse ? (
                            <p className="text-muted-foreground text-sm leading-snug">
                              {t("chain.sourcesReuseLine")}
                            </p>
                          ) : (
                            <>
                              <div className="text-sm font-medium">
                                {t("chain.sourcesNewLine", { count: selectedSourceCount })}
                              </div>
                              {selectedSourceTitles.length > 0 ? (
                                <p className="text-muted-foreground text-[13px] leading-snug">
                                  {selectedSourceTitles.slice(0, 3).join(" · ")}
                                  {selectedSourceTitles.length > 3
                                    ? ` · ${t("chain.moreSources", {
                                        count: selectedSourceTitles.length - 3,
                                      })}`
                                    : ""}
                                </p>
                              ) : null}
                              {selectedSourceCount > 0 ? (
                                <TechDetail label={t("chain.technicalToggle")}>
                                  <p>
                                    {t("chain.sourcesBreakdown", {
                                      catalog: selectedCatalog.size,
                                      datasets: selectedDatasets.size,
                                    })}
                                  </p>
                                  {includeEservice && proposal.eservice ? (
                                    <p className="text-muted-foreground break-all">
                                      {t("chain.eservicePortal", {
                                        name: proposal.eservice.municipalityName,
                                      })}{" "}
                                      · {proposal.eservice.url}
                                    </p>
                                  ) : null}
                                </TechDetail>
                              ) : null}
                            </>
                          )}
                        </ChainLevel>

                        <ChainLevel
                          icon={<MessagesSquare className="size-4" />}
                          label={t("chain.chatLevel")}
                          last
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm">{t("chain.chatLine")}</span>
                            <Badge variant="outline">{t("chain.pendingBadge")}</Badge>
                          </div>
                        </ChainLevel>
                      </div>

                      {!isReuse ? (
                        <div className="bg-surface-2 text-muted-foreground flex items-start gap-2.5 rounded-lg p-3 text-[13px]">
                          <CircleAlert className="mt-0.5 size-4 shrink-0" />
                          <span>{t("reviewIndexNote")}</span>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div className={cn(FOOTER_BAND, "sm:justify-between")}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="lg"
                    onClick={() => {
                      const prev = flow[stepIndex - 1];
                      if (prev) setStep(prev);
                      else reset();
                    }}
                    disabled={loading || applying}
                  >
                    {stepIndex === 0 ? tCommon("cancel") : t("back")}
                  </Button>
                  {step === "review" ? (
                    <Button
                      type="button"
                      size="lg"
                      onClick={onApply}
                      disabled={!basicsValid || (!isReuse && incompleteDataset)}
                    >
                      {applying ? <Loader2 className="size-4 animate-spin" /> : null}
                      {applying
                        ? `${isReuse ? t("confirmApplying") : t("applying")} …`
                        : isReuse
                          ? t("confirmApply")
                          : t("apply")}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="lg"
                      onClick={goNext}
                      disabled={
                        (step === "goal" && goal.trim().length < 10) ||
                        (step === "space" && !basicsValid) ||
                        (step === "capabilities" && enableFileUpload && !fileCompletionModelId)
                      }
                    >
                      {step === "goal" ? (
                        <>
                          {loading ? (
                            <Loader2 className="size-4 animate-spin" />
                          ) : (
                            <Sparkles className="size-4" />
                          )}
                          {loading ? `${t("suggesting")} …` : t("suggest")}
                        </>
                      ) : (
                        t("next")
                      )}
                    </Button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type ExposeState = "idle" | "pending" | "done" | "error";
type GrantOption = { id: string; name: string };

/**
 * Post-apply phase — "Gör den sökbar", the last link in the chain. The space is
 * created but nobody can search it yet, so leaving the wizard without a plan is
 * itself a choice the operator must make explicitly. Two screens:
 *
 * **Choice** — a mini chain (yta ✓ → källor ↻ → åtkomst ◌) plus three explicit
 * paths, "Koppla en chatt" preselected:
 *  - **Koppla en chatt** → the deliver screen below.
 *  - **Använd MCP-endpointen direkt** — mints a headless grant scoped to the
 *    assembled spaces and hands off to the grant page, which shows the endpoint
 *    URL + one-time bearer (via the same `stashBearer` handoff the create
 *    dialog uses).
 *  - **Inte nu — påminn mig på Översikt** — exits to the dashboard; nothing is
 *    persisted, the chain strip there derives the incomplete link from data.
 *
 * **Deliver** — the integration path: create + provision a new grant (name the
 * access, pick an OpenWebUI model or Eneo space) or widen an existing grant.
 * Preselected + locked to attach when launched from a grant's page (that launch
 * skips the choice screen entirely).
 *
 * Testing the corpus is left to the client's own platform (we don't embed a chat
 * here). Instead we surface the live indexing status of the freshly-installed
 * sources, since they fetch in the background and fill in over the next minutes.
 *
 * Renders as the three bands (header / scroll / footer) of the shared content
 * column so the rail stays visible with steps 1-5 checked and "Gör den sökbar"
 * active.
 */
function ExposeAndIndexPhase({
  applied,
  reachTargets,
  presetGrant,
  stepTotal,
  onDone,
  onExit,
}: {
  applied: AppliedPackage;
  reachTargets: ReachTargets;
  presetGrant: GoalFunnelTarget | null;
  /** Rail length including this terminal step — for the "Steg N av N" eyebrow. */
  stepTotal: number;
  onDone: () => void;
  /** Leave the wizard toward an explicit destination (grant page, Översikt). */
  onExit: (path: string) => void;
}) {
  const t = useTranslations("SpaceSetup");
  const primary = applied.spaces[0];
  const hasOwui = reachTargets.openwebui.length > 0;
  const hasEneo = reachTargets.eneo.length > 0;
  const canProvision = hasOwui || hasEneo;

  // Grant destinations. When launched from a grant page the picker is locked to
  // that one grant; otherwise we lazy-fetch the attachable grants on mount so a
  // grant created moments earlier shows up.
  const [grants, setGrants] = useState<GrantOption[]>(
    presetGrant ? [{ id: presetGrant.grantId, name: presetGrant.grantName }] : [],
  );
  // Create-new is the preselected default (the common outcome). A launch from a
  // grant page is the exception — it locks to attaching to that grant.
  const [destination, setDestination] = useState<"existing" | "new">(
    presetGrant ? "existing" : "new",
  );
  const [selectedGrantId, setSelectedGrantId] = useState<string>(presetGrant?.grantId ?? "");
  const [grantName, setGrantName] = useState<string>(primary ? primary.name : "");
  const [target, setTarget] = useState<ProvisionTarget | null>(null);
  const [exposeState, setExposeState] = useState<ExposeState>("idle");
  // The reason an expose/attach failed, surfaced inline by the integration step
  // (the normalized client message, e.g. "Eneo at http://… is unreachable …").
  const [exposeError, setExposeError] = useState<string | null>(null);
  const onTargetChange = useCallback((next: ProvisionTarget | null) => setTarget(next), []);

  // A grant-page launch skips the choice screen — it is already committed to
  // attaching the knowledge to that grant.
  const [screen, setScreen] = useState<"choice" | "deliver">(presetGrant ? "deliver" : "choice");
  const [choice, setChoice] = useState<"connect" | "mcp" | "later">("connect");
  // Reuse installs nothing, so with no sources the indexing link starts done.
  const [indexingDone, setIndexingDone] = useState(applied.sources.length === 0);

  useEffect(() => {
    if (presetGrant) return; // locked to the launching grant — no list needed
    let alive = true;
    listAttachableGrantsAction()
      .then((list) => {
        if (!alive) return;
        setGrants(list);
        // Preselect a grant for the "existing" path without switching the default
        // away from "create new" — the operator chooses where to go.
        const first = list[0];
        if (first) setSelectedGrantId(first.id);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [presetGrant]);

  const canAttach = grants.length > 0;
  const showChoice = canAttach && canProvision;
  // The single active path when only one destination is possible.
  const effective = showChoice ? destination : canAttach ? "existing" : "new";

  async function attachToGrant() {
    if (!selectedGrantId || exposeState === "pending") return;
    setExposeState("pending");
    setExposeError(null);
    try {
      await addApiKeyCollectionsAction(selectedGrantId, { collections: applied.collectionIds });
      setExposeState("done");
      toast.success(t("attach.success"));
    } catch (err) {
      setExposeState("error");
      setExposeError(err instanceof Error ? err.message : null);
    }
  }

  /**
   * Attach the freshly minted grant to the declared service as its first
   * channel. Runs BEFORE provisioning so a provisioning failure still leaves
   * the channel on the service page with a recoverable "sync/publish" action.
   * Best-effort: a failed attach never blocks the delivery itself. The
   * widen-existing-grant path deliberately does NOT attach — a shared grant
   * may reach other services' knowledge, and a grant serves exactly one
   * service.
   */
  async function attachChannelToService(apiKeyId: string) {
    if (!applied.serviceSlug) return;
    try {
      await attachServiceChannelAction(applied.serviceSlug, { apiKeyId });
    } catch {
      // The service page's readiness fold surfaces the missing channel.
    }
  }

  async function exposeToTarget() {
    if (!target || exposeState === "pending") return;
    setExposeState("pending");
    setExposeError(null);
    try {
      const grant = await createApiKeyAction({
        name: grantName.trim() || (primary ? primary.name : "Assistant"),
        surfaces: ["mcp"],
        collections: applied.collectionIds,
        // The grant reflects exactly the tools the operator chose (search +
        // datasets/file-upload as picked), matching what the endpoint now exposes.
        capabilities: applied.capabilities,
      });
      await attachChannelToService(grant.id);
      await provisionGrantToTargetAction({ apiKeyId: grant.id, target });
      setExposeState("done");
      toast.success(t("expose.success"));
    } catch (err) {
      setExposeState("error");
      setExposeError(err instanceof Error ? err.message : null);
    }
  }

  // No integration AND nothing to attach to ⇒ the chat path can't run; the card
  // stays visible (it teaches what's possible) but disabled, and the MCP path
  // becomes the effective default.
  const connectDisabled = !canProvision && !canAttach;
  const effectiveChoice = connectDisabled && choice === "connect" ? "mcp" : choice;

  /** MCP path: mint a headless grant and hand off to the grant page (URL + one-time key). */
  async function mintHeadlessGrant() {
    if (exposeState === "pending") return;
    setExposeState("pending");
    setExposeError(null);
    try {
      const grant = await createApiKeyAction({
        name: primary ? primary.name : "MCP",
        surfaces: ["mcp"],
        collections: applied.collectionIds,
        capabilities: applied.capabilities,
      });
      await attachChannelToService(grant.id);
      stashBearer(grant.id, grant.cleartext);
      onExit(`/api-keys/${grant.id}`);
    } catch (err) {
      setExposeState("error");
      setExposeError(err instanceof Error ? err.message : null);
    }
  }

  function onChoicePrimary() {
    if (effectiveChoice === "connect") setScreen("deliver");
    else if (effectiveChoice === "later") onExit("/");
    else void mintHeadlessGrant();
  }

  // The mini chain — the same visual grammar as Översikt's kedjeremsa, scoped
  // to what the wizard just assembled. The delivery link is what this step closes.
  const miniChainCells: ChainCellDef[] = [
    { key: "space", tone: "ok", line: t("reach.miniChain.spaceCreated") },
    {
      key: "sources",
      tone: indexingDone ? "ok" : "progress",
      line: indexingDone ? t("reach.miniChain.sourcesReady") : t("reach.miniChain.sourcesIndexing"),
    },
    { key: "delivery", tone: "muted", line: t("reach.miniChain.deliveryMissing") },
  ];

  const stepEyebrow = (
    <span className="text-muted-foreground mt-2 font-mono text-[11px] tracking-[0.12em] whitespace-nowrap uppercase">
      {t("stepIndicator", { current: stepTotal, total: stepTotal })}
    </span>
  );

  if (screen === "choice") {
    return (
      <>
        <div className={HEADER_BAND}>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <div className="bg-success-muted flex size-8 shrink-0 items-center justify-center rounded-full">
                <Check className="text-success size-[18px]" />
              </div>
              <DialogTitle className={STEP_TITLE}>{t("reach.title")}</DialogTitle>
            </div>
            {stepEyebrow}
          </div>
          <DialogDescription className="text-[14px] leading-[1.55]">
            {t.rich("reach.body", { b: (chunks) => <strong>{chunks}</strong> })}
          </DialogDescription>
        </div>

        <div className={cn(SCROLL_BAND, "grid content-start gap-5")}>
          <div className="border-border bg-card rounded-lg border px-3.5 py-2.5">
            <ChainStrip
              variant="compact"
              aria-label={t("reach.miniChainLabel")}
              cells={miniChainCells}
            />
          </div>

          <RadioGroup value={effectiveChoice} onValueChange={(v) => setChoice(v as typeof choice)}>
            <RadioGroupCard
              value="connect"
              disabled={connectDisabled}
              title={
                <span className="flex flex-wrap items-center gap-1.5">
                  {t("reach.choice.connectTitle")}
                  {hasEneo ? <Badge variant="outline">Eneo</Badge> : null}
                  {hasOwui ? <Badge variant="outline">OpenWebUI</Badge> : null}
                </span>
              }
              description={
                connectDisabled ? (
                  <>
                    {t("reach.noIntegration")}{" "}
                    <Link
                      href="/integrations"
                      className="text-brand font-medium underline-offset-4 hover:underline"
                    >
                      {t("reach.connectLink")}
                    </Link>
                  </>
                ) : (
                  t("reach.choice.connectDesc")
                )
              }
            />
            <RadioGroupCard
              value="mcp"
              title={
                <span className="flex flex-wrap items-center gap-1.5">
                  {t("reach.choice.mcpTitle")}
                  {applied.spaces.map((s) => (
                    <Badge
                      key={s.mcpServerSlug}
                      variant="neutral"
                      className="font-mono text-[11px]"
                    >
                      {s.mcpServerSlug}
                    </Badge>
                  ))}
                </span>
              }
              description={t("reach.choice.mcpDesc")}
            />
            <RadioGroupCard
              value="later"
              title={t("reach.choice.laterTitle")}
              description={t("reach.choice.laterDesc")}
            />
          </RadioGroup>

          {exposeState === "error" ? (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t("expose.errorTitle")}</AlertTitle>
              <AlertDescription>{exposeError ?? t("expose.error")}</AlertDescription>
            </Alert>
          ) : null}

          {applied.sources.length > 0 && primary ? (
            <SetupIndexingStatus
              sources={applied.sources}
              slug={primary.slug}
              onAllDone={setIndexingDone}
            />
          ) : null}
        </div>

        <div className={cn(FOOTER_BAND, "sm:justify-end")}>
          <Button
            type="button"
            size="lg"
            disabled={exposeState === "pending"}
            onClick={onChoicePrimary}
          >
            {exposeState === "pending" ? <Loader2 className="size-4 animate-spin" /> : null}
            {t(`reach.cta.${effectiveChoice}`)}
            <ArrowRight className="size-4" />
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className={HEADER_BAND}>
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="bg-success-muted flex size-8 shrink-0 items-center justify-center rounded-full">
              <Check className="text-success size-[18px]" />
            </div>
            <DialogTitle className={STEP_TITLE}>{t("reach.title")}</DialogTitle>
          </div>
          {stepEyebrow}
        </div>
        <DialogDescription className="text-[14px] leading-[1.55]">
          {t.rich("reach.body", { b: (chunks) => <strong>{chunks}</strong> })}
        </DialogDescription>
      </div>

      <div className={cn(SCROLL_BAND, "grid content-start gap-6")}>
        {/* One-line recap of the assembled chain — closes the loop for operators
            who want to see exactly what was wired up (space · sources · endpoint). */}
        <p className="text-muted-foreground font-mono text-xs break-words">
          {t("chain.recapLine", {
            spaces: applied.spaces.map((s) => s.name).join(", "),
            count: applied.sources.length,
            endpoint: applied.spaces.map((s) => s.mcpServerSlug).join(", "),
          })}
        </p>
        <section className="grid gap-3">
          <div className="text-sm font-medium">{t("destination.heading")}</div>

          {exposeState === "done" ? (
            <div className="border-border bg-card grid gap-2 rounded-lg border p-3 text-sm">
              <div className="text-success flex items-center gap-2">
                <Check className="size-4" />
                {effective === "existing" ? t("attach.success") : t("expose.success")}
              </div>
              {effective === "existing" && selectedGrantId ? (
                <Link
                  href={`/api-keys/${selectedGrantId}`}
                  className="text-brand font-medium underline-offset-4 hover:underline"
                >
                  {t("attach.viewGrant")}
                </Link>
              ) : null}
            </div>
          ) : (
            <>
              {showChoice ? (
                <RadioGroup
                  value={destination}
                  onValueChange={(v) => setDestination(v as "existing" | "new")}
                  className="sm:grid-cols-2"
                >
                  <RadioGroupCard
                    value="new"
                    title={t("destination.newTitle")}
                    description={t("destination.newDesc")}
                  />
                  <RadioGroupCard
                    value="existing"
                    title={t("destination.attachTitle")}
                    description={t("destination.attachDesc")}
                  />
                </RadioGroup>
              ) : null}

              {effective === "new" && canProvision ? (
                <div className="grid gap-4">
                  <div className="grid gap-1.5">
                    <Label htmlFor="grant-name">{t("expose.nameLabel")}</Label>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Input
                        id="grant-name"
                        className="sm:flex-1"
                        placeholder={t("expose.namePlaceholder")}
                        value={grantName}
                        onChange={(e) => setGrantName(e.target.value)}
                      />
                      <Button
                        type="button"
                        className="h-(--control-h) shrink-0"
                        disabled={!target}
                        onClick={exposeToTarget}
                      >
                        {exposeState === "pending" ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : null}
                        {t("expose.button")}
                      </Button>
                    </div>
                    <p className="text-muted-foreground text-xs">{t("expose.hint")}</p>
                  </div>
                  {/* The integration-aware target picker — required to know where to
                      expose (which OpenWebUI model / Eneo space). */}
                  <ProvisionTargetFields onChange={onTargetChange} />
                </div>
              ) : null}

              {effective === "existing" ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="attach-grant">{t("attach.grantLabel")}</Label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Select
                      value={selectedGrantId}
                      onValueChange={(v) => v && setSelectedGrantId(v)}
                      disabled={presetGrant !== null}
                    >
                      <SelectTrigger id="attach-grant" className="min-w-0 sm:flex-1">
                        <SelectValue placeholder={t("attach.grantPlaceholder")}>
                          {(value: unknown) =>
                            grants.find((g) => g.id === value)?.name ?? t("attach.grantPlaceholder")
                          }
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {grants.map((g) => (
                          <SelectItem key={g.id} value={g.id}>
                            {g.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      className="h-(--control-h) shrink-0"
                      disabled={!selectedGrantId}
                      onClick={attachToGrant}
                    >
                      {exposeState === "pending" ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : null}
                      {t("attach.button")}
                    </Button>
                  </div>
                </div>
              ) : null}

              {exposeState === "error" ? (
                <Alert variant="destructive">
                  <CircleAlert />
                  <AlertTitle>{t("expose.errorTitle")}</AlertTitle>
                  <AlertDescription>{exposeError ?? t("expose.error")}</AlertDescription>
                </Alert>
              ) : null}
            </>
          )}
        </section>

        {applied.sources.length > 0 && primary ? (
          <SetupIndexingStatus
            sources={applied.sources}
            slug={primary.slug}
            onAllDone={setIndexingDone}
          />
        ) : null}
      </div>

      <div className={cn(FOOTER_BAND, "sm:justify-between")}>
        {/* Bakåt returns to the choice screen — hidden once delivered (nothing to
            undo) and for grant-page launches (they never saw the choice screen). */}
        {!presetGrant && exposeState !== "done" ? (
          <Button type="button" variant="ghost" size="lg" onClick={() => setScreen("choice")}>
            {t("back")}
          </Button>
        ) : (
          <span aria-hidden />
        )}
        <Button type="button" size="lg" onClick={onDone}>
          {t("reach.done")}
          <ArrowRight className="size-4" />
        </Button>
      </div>
    </>
  );
}
