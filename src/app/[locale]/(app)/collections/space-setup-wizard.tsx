"use client";

/**
 * Goal-first space-setup wizard. The operator describes a purpose in plain
 * language; the helper model proposes existing spaces to reuse and a new space
 * with a recommended source set. Built on the shared wizard chrome
 * (`_components/wizard.tsx`) so it matches the endpoint/grant create flows: a
 * numbered step rail, "Step X of N" header, and a two-pane dialog.
 *
 * Step 1's "Next" runs the (async) suggestion; reaching steps 2-4 implies a
 * proposal exists. The review step's primary button applies directly.
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowRight, Check, ExternalLink, Loader2, Sparkles } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import { Badge } from "@/components/ui/badge";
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
import {
  WizardRail,
  WizardReviewRow,
  WizardStepHeader,
  type WizardStepItem,
} from "../_components/wizard";
import { suggestSpaceSetupAction, applySpaceSetupAction } from "@/app/actions/space-setup";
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
import type { HydratedSpaceSetupProposal } from "@/lib/commands/space-setup";
import type { ReachTargets } from "@/lib/commands/integrations";
import { SetupIndexingStatus, type SetupSource } from "./_components/setup-indexing-status";
import { KoladaParams } from "../open-data/_components/dataset-params/kolada";
import { ScbParams } from "../open-data/_components/dataset-params/scb";
import { SocialstyrelsenParams } from "../open-data/_components/dataset-params/socialstyrelsen";
import type { DatasetParamsState } from "../open-data/_components/dataset-params/types";

type EmbeddingModelOption = { id: string; name: string; providerLabel: string };
type WizardStep = 1 | 2 | 3 | 4;
const TOTAL_STEPS = 4;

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
};

const DATASET_PARAMS = {
  kolada: KoladaParams,
  scb: ScbParams,
  socialstyrelsen: SocialstyrelsenParams,
} as const;

function groupByProvider(models: EmbeddingModelOption[]): [string, EmbeddingModelOption[]][] {
  const map = new Map<string, EmbeddingModelOption[]>();
  for (const m of models) {
    const list = map.get(m.providerLabel) ?? [];
    list.push(m);
    map.set(m.providerLabel, list);
  }
  return Array.from(map.entries());
}

export function SpaceSetupWizard({
  open,
  onOpenChange,
  availableModels,
  defaultEmbeddingModelId,
  reachTargets = { openwebui: [], eneo: [] },
  target = null,
}: {
  /** Controlled by the parent create menu — this dialog has no trigger of its own. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  availableModels: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
  /** Configured downstream chat integrations the new space can be exposed to (Reach step). */
  reachTargets?: ReachTargets;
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

  const [step, setStep] = useState<WizardStep>(1);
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
  const [selectedCatalog, setSelectedCatalog] = useState<Set<string>>(new Set());
  const [includeEservice, setIncludeEservice] = useState(false);
  const [selectedDatasets, setSelectedDatasets] = useState<Set<string>>(new Set());
  const [datasetParams, setDatasetParams] = useState<Record<string, DatasetParamsState>>({});

  function reset() {
    onOpenChange(false);
    setTimeout(() => {
      setStep(1);
      setGoal("");
      setSuggestedGoal("");
      setProposal(null);
      setReuseSpaces([]);
      setName("");
      setSlug("");
      setDescription("");
      setQuestions("");
      setModelId(defaultEmbeddingModelId ?? "");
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

  // Step 1 → 2: (re)run the suggestion only when the goal changed; otherwise just
  // advance so back-navigation doesn't clobber edits.
  async function suggestAndAdvance() {
    if (proposal && goal.trim() === suggestedGoal) {
      setStep(2);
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
      setStep(2);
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

  /** Toggle an existing space in/out of the reuse set (use-as-is, multi-select). */
  function toggleReuse(space: { slug: string; name: string }) {
    setReuseSpaces((prev) =>
      prev.some((s) => s.slug === space.slug)
        ? prev.filter((s) => s.slug !== space.slug)
        : [...prev, space],
    );
  }

  function goNext() {
    if (step === 1) return void suggestAndAdvance();
    if (step === 2 && !basicsValid) return;
    setStep((step + 1) as WizardStep);
  }

  async function onApply() {
    if (!proposal) return;
    setApplying(true);
    try {
      if (isReuse) {
        // Reuse: use the selected existing spaces as-is. Resolve each to its id +
        // paired endpoint (installs nothing — they are never modified).
        const resolved = await Promise.all(
          reuseSpaces.map(async (sp) => {
            const r = await applySpaceSetupAction({
              reuseSlug: sp.slug,
              catalogEntryIds: [],
              eservice: null,
              datasets: [],
              runNow: false,
            });
            return {
              slug: r.slug,
              name: sp.name,
              mcpServerSlug: r.mcpServerSlug,
              id: r.collectionId,
            };
          }),
        );
        setApplied({
          spaces: resolved.map(({ slug, name, mcpServerSlug }) => ({ slug, name, mcpServerSlug })),
          collectionIds: resolved.map((r) => r.id),
          // Reuse installs nothing — existing spaces are used as-is.
          sources: [],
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
      });
      toast.success(t("applySuccess", { count: result.installed.length }));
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

  const railSteps: WizardStepItem[] = [
    { value: 1, title: t("goalStepTitle"), description: t("goalStepShort") },
    { value: 2, title: t("basicsStepTitle"), description: t("basicsStepShort") },
    { value: 3, title: t("sourcesStepTitle"), description: t("sourcesStepShort") },
    { value: 4, title: t("reviewStepTitle"), description: t("reviewStepShort") },
  ];

  const busy = loading || applying;

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : reset())}>
      <DialogContent className="flex h-[min(90vh,760px)] max-h-[90vh] flex-col overflow-hidden p-0 sm:max-w-3xl">
        {applied ? (
          <ExposeAndIndexPhase
            applied={applied}
            reachTargets={reachTargets}
            presetGrant={target}
            onDone={finishToCollection}
          />
        ) : (
          <div className="grid min-h-0 flex-1 md:grid-cols-[240px_minmax(0,1fr)]">
            <aside className="bg-surface-2/55 border-border flex min-h-0 flex-col gap-5 border-b p-5 md:border-r md:border-b-0">
              <div className="grid gap-2 pr-8 md:pr-0">
                <div className="bg-background ring-border flex size-9 items-center justify-center rounded-lg ring-1">
                  <Sparkles className="text-brand size-4" />
                </div>
                <div className="grid gap-1">
                  <div className="font-heading text-base leading-tight font-medium">
                    {t("title")}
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
                      title={t("goalStepTitle")}
                      description={t("goalDescription")}
                      indicator={t("stepIndicator", { current: 1, total: TOTAL_STEPS })}
                    />
                    <div className="grid gap-1.5">
                      <Label htmlFor="ss-goal">{t("goalLabel")}</Label>
                      <Textarea
                        id="ss-goal"
                        autoFocus
                        rows={4}
                        minLength={10}
                        placeholder={t("goalPlaceholder")}
                        value={goal}
                        onChange={(e) => setGoal(e.target.value)}
                      />
                    </div>
                  </div>
                ) : null}

                {step === 2 && proposal ? (
                  <div className="grid gap-5">
                    <WizardStepHeader
                      title={t("basicsStepTitle")}
                      description={t("basicsDescription")}
                      indicator={t("stepIndicator", { current: 2, total: TOTAL_STEPS })}
                    />
                    {proposal.existingMatches.length > 0 && (
                      <div className="border-border bg-card grid gap-2 rounded-lg border p-3">
                        <div className="text-sm font-medium">{t("existingHeading")}</div>
                        <p className="text-muted-foreground text-xs">{t("existingHint")}</p>
                        <ul className="grid gap-1.5">
                          {proposal.existingMatches.map((m) => {
                            const selected = reuseSpaces.some((s) => s.slug === m.slug);
                            return (
                              <li
                                key={m.slug}
                                className="border-border flex items-start justify-between gap-3 rounded-md border p-2 text-sm"
                              >
                                <span className="grid min-w-0 gap-0.5">
                                  <span className="flex items-center gap-2">
                                    <Badge variant="secondary" className="shrink-0">
                                      {t(`relevance.${m.relevance}`)}
                                    </Badge>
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
                                  <span className="text-muted-foreground">{m.reason}</span>
                                </span>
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
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}

                    {isReuse ? (
                      <div className="border-border bg-card flex items-center justify-between gap-3 rounded-lg border p-3">
                        <span className="text-sm">
                          {t("reusingLabel", { count: reuseSpaces.length })}
                        </span>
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
                            <SelectTrigger id="ss-model" className="w-full min-w-0 overflow-hidden">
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

                {step === 3 && proposal && isReuse ? (
                  <div className="grid gap-5">
                    <WizardStepHeader
                      title={t("sourcesStepTitle")}
                      description={t("reuseSourcesNote")}
                      indicator={t("stepIndicator", { current: 3, total: TOTAL_STEPS })}
                    />
                    <p className="text-muted-foreground text-sm">{t("reuseSourcesBody")}</p>
                  </div>
                ) : null}

                {step === 3 && proposal && !isReuse ? (
                  <div className="grid gap-5">
                    <WizardStepHeader
                      title={t("sourcesStepTitle")}
                      description={t("sourcesDescription")}
                      indicator={t("stepIndicator", { current: 3, total: TOTAL_STEPS })}
                    />
                    {proposal.catalogEntries.length === 0 &&
                    !proposal.eservice &&
                    proposal.datasets.length === 0 ? (
                      <p className="text-muted-foreground text-sm">{t("sourcesEmpty")}</p>
                    ) : null}

                    {(proposal.catalogEntries.length > 0 || proposal.eservice) && (
                      <div className="grid gap-2">
                        <div className="text-sm font-medium">{t("sourcesHeading")}</div>
                        {proposal.catalogEntries.map((c) => (
                          <label key={c.entryId} className="flex items-start gap-2 text-sm">
                            <Checkbox
                              className="mt-0.5"
                              checked={selectedCatalog.has(c.entryId)}
                              onCheckedChange={() =>
                                toggle(selectedCatalog, c.entryId, setSelectedCatalog)
                              }
                            />
                            <span>
                              <span className="font-medium">{c.label}</span>{" "}
                              <span className="text-muted-foreground">— {c.reason}</span>
                            </span>
                          </label>
                        ))}
                        {proposal.eservice && (
                          <label className="flex items-start gap-2 text-sm">
                            <Checkbox
                              className="mt-0.5"
                              checked={includeEservice}
                              onCheckedChange={() => setIncludeEservice((v) => !v)}
                            />
                            <span>
                              <span className="font-medium">
                                {t("eserviceLabel", { name: proposal.eservice.municipalityName })}
                              </span>{" "}
                              <span className="text-muted-foreground">
                                — {proposal.eservice.url}
                              </span>
                            </span>
                          </label>
                        )}
                      </div>
                    )}

                    {proposal.datasets.length > 0 && (
                      <div className="grid gap-3">
                        <div className="grid gap-1">
                          <div className="text-sm font-medium">{t("datasetsHeading")}</div>
                          <p className="text-muted-foreground text-xs">{t("datasetsHint")}</p>
                        </div>
                        {proposal.datasets.map((d) => {
                          const Params = DATASET_PARAMS[d.providerId];
                          const checked = selectedDatasets.has(d.entryId);
                          return (
                            <div key={d.entryId} className="grid gap-2">
                              <label className="flex items-start gap-2 text-sm">
                                <Checkbox
                                  className="mt-0.5"
                                  checked={checked}
                                  onCheckedChange={() =>
                                    toggle(selectedDatasets, d.entryId, setSelectedDatasets)
                                  }
                                />
                                <span>
                                  <span className="font-medium">{d.label}</span>{" "}
                                  <span className="text-muted-foreground">— {d.reason}</span>
                                </span>
                              </label>
                              {checked && (
                                <div className="border-border ml-6 grid gap-3 border-l pl-4">
                                  <Params
                                    open={open}
                                    onChange={(state) =>
                                      setDatasetParams((prev) => ({ ...prev, [d.entryId]: state }))
                                    }
                                  />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : null}

                {step === 4 && proposal ? (
                  <div className="grid gap-5">
                    <WizardStepHeader
                      title={t("reviewStepTitle")}
                      description={t("reviewDescription")}
                      indicator={t("stepIndicator", { current: 4, total: TOTAL_STEPS })}
                    />
                    <div className="border-border bg-card grid gap-3 rounded-lg border p-4">
                      {isReuse ? (
                        <WizardReviewRow
                          label={t("reviewTargetExisting")}
                          value={reuseSpaces.map((s) => s.name).join(", ")}
                        />
                      ) : (
                        <>
                          <WizardReviewRow label={t("nameLabel")} value={name.trim() || "—"} />
                          <WizardReviewRow label={t("slugLabel")} value={slug.trim() || "—"} />
                          <WizardReviewRow
                            label={t("descriptionLabel")}
                            value={description.trim() || "—"}
                          />
                          <WizardReviewRow
                            label={t("reviewSources")}
                            value={String(selectedCatalog.size)}
                          />
                          <WizardReviewRow
                            label={t("reviewEservice")}
                            value={
                              includeEservice && proposal.eservice
                                ? proposal.eservice.municipalityName
                                : t("reviewNone")
                            }
                          />
                          <WizardReviewRow
                            label={t("reviewDatasets")}
                            value={String(selectedDatasets.size)}
                          />
                        </>
                      )}
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="bg-muted/50 border-border flex flex-col-reverse gap-2 border-t p-4 sm:flex-row sm:justify-between">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => (step === 1 ? reset() : setStep((step - 1) as WizardStep))}
                  disabled={busy}
                >
                  {step === 1 ? tCommon("cancel") : t("back")}
                </Button>
                {step === 4 ? (
                  <Button
                    type="button"
                    onClick={onApply}
                    disabled={applying || !basicsValid || incompleteDataset}
                  >
                    {applying ? t("applying") : t("apply")}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    onClick={goNext}
                    disabled={
                      busy ||
                      (step === 1 && goal.trim().length < 10) ||
                      (step === 2 && !basicsValid)
                    }
                  >
                    {step === 1 && loading ? t("suggesting") : t("next")}
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

type ExposeState = "idle" | "pending" | "done" | "error";
type GrantOption = { id: string; name: string };

/**
 * Post-apply phase: the knowledge is assembled, now route it to a chat **client**.
 * Two destinations:
 *  - **Add to an existing grant** — widen a grant that's already wired to its
 *    client so it also reaches the new space. No new grant, no re-provisioning.
 *    Preselected + locked when the funnel was launched from a grant's page.
 *  - **Create + provision a new grant** — the integration-aware path: pick an
 *    OpenWebUI model or Eneo space (+ assistant), mint a grant scoped to the
 *    assembled spaces, and provision it silently (no bearer shown).
 *
 * Testing the corpus is left to the client's own platform (we don't embed a chat
 * here). Instead we surface the live indexing status of the freshly-installed
 * sources, since they fetch in the background and fill in over the next minutes.
 */
function ExposeAndIndexPhase({
  applied,
  reachTargets,
  presetGrant,
  onDone,
}: {
  applied: AppliedPackage;
  reachTargets: ReachTargets;
  presetGrant: GoalFunnelTarget | null;
  onDone: () => void;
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
  const [destination, setDestination] = useState<"existing" | "new">(
    presetGrant ? "existing" : "new",
  );
  const [selectedGrantId, setSelectedGrantId] = useState<string>(presetGrant?.grantId ?? "");
  const [target, setTarget] = useState<ProvisionTarget | null>(null);
  const [exposeState, setExposeState] = useState<ExposeState>("idle");
  const onTargetChange = useCallback((next: ProvisionTarget | null) => setTarget(next), []);

  useEffect(() => {
    if (presetGrant) return; // locked to the launching grant — no list needed
    let alive = true;
    listAttachableGrantsAction()
      .then((list) => {
        if (!alive) return;
        setGrants(list);
        // Prefer attaching to an existing grant when there is one — it's the
        // lower-friction outcome (no new credential to wire up).
        const first = list[0];
        if (first) {
          setSelectedGrantId(first.id);
          setDestination("existing");
        }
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
    if (!selectedGrantId) return;
    setExposeState("pending");
    try {
      await addApiKeyCollectionsAction(selectedGrantId, { collections: applied.collectionIds });
      setExposeState("done");
      toast.success(t("attach.success"));
    } catch (err) {
      setExposeState("error");
      toast.error(err instanceof Error ? err.message : t("expose.error"));
    }
  }

  async function exposeToTarget() {
    if (!target) return;
    setExposeState("pending");
    try {
      const grant = await createApiKeyAction({
        name: primary ? primary.name : "Assistant",
        surfaces: ["mcp"],
        collections: applied.collectionIds,
      });
      await provisionGrantToTargetAction({ apiKeyId: grant.id, target });
      setExposeState("done");
      toast.success(t("expose.success"));
    } catch (err) {
      setExposeState("error");
      toast.error(err instanceof Error ? err.message : t("expose.error"));
    }
  }

  return (
    <div className="grid min-h-0 flex-1 grid-rows-[auto_1fr_auto]">
      <div className="border-border grid gap-1 border-b px-6 py-5">
        <div className="flex items-center gap-2">
          <div className="bg-success/10 flex size-7 items-center justify-center rounded-full">
            <Check className="text-success size-4" />
          </div>
          <div className="font-heading text-base font-medium">{t("reach.title")}</div>
        </div>
        <p className="text-muted-foreground text-sm">{t("reach.body")}</p>
      </div>

      <div className="grid min-h-0 gap-5 overflow-y-auto px-6 py-5">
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
                    value="existing"
                    title={t("destination.attachTitle")}
                    description={t("destination.attachDesc")}
                  />
                  <RadioGroupCard
                    value="new"
                    title={t("destination.newTitle")}
                    description={t("destination.newDesc")}
                  />
                </RadioGroup>
              ) : null}

              {effective === "existing" ? (
                <div className="border-border bg-card grid gap-3 rounded-lg border p-3">
                  <div className="grid gap-2">
                    <Label htmlFor="attach-grant">{t("attach.grantLabel")}</Label>
                    <Select
                      value={selectedGrantId}
                      onValueChange={(v) => v && setSelectedGrantId(v)}
                      disabled={presetGrant !== null}
                    >
                      <SelectTrigger id="attach-grant" className="w-full min-w-0">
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
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    className="justify-self-start"
                    disabled={!selectedGrantId || exposeState === "pending"}
                    onClick={attachToGrant}
                  >
                    {exposeState === "pending" ? <Loader2 className="size-4 animate-spin" /> : null}
                    {t("attach.button")}
                  </Button>
                </div>
              ) : null}

              {effective === "new" && canProvision ? (
                <div className="border-border bg-card grid gap-3 rounded-lg border p-3">
                  <ProvisionTargetFields onChange={onTargetChange} />
                  <Button
                    type="button"
                    size="sm"
                    className="justify-self-start"
                    disabled={!target || exposeState === "pending"}
                    onClick={exposeToTarget}
                  >
                    {exposeState === "pending" ? <Loader2 className="size-4 animate-spin" /> : null}
                    {t("expose.button")}
                  </Button>
                </div>
              ) : null}

              {!canAttach && !canProvision ? (
                <div className="border-border bg-card grid gap-2 rounded-lg border p-3 text-sm">
                  <p className="text-muted-foreground">{t("reach.noIntegration")}</p>
                  <Link
                    href="/integrations"
                    className="text-brand font-medium underline-offset-4 hover:underline"
                  >
                    {t("reach.connectLink")}
                  </Link>
                </div>
              ) : null}
            </>
          )}
        </section>

        {applied.sources.length > 0 && primary ? (
          <SetupIndexingStatus sources={applied.sources} slug={primary.slug} />
        ) : null}
      </div>

      <div className="bg-muted/50 border-border flex justify-end border-t p-4">
        <Button type="button" onClick={onDone}>
          {t("reach.done")}
          <ArrowRight className="size-4" />
        </Button>
      </div>
    </div>
  );
}
