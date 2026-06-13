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
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Sparkles } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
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
import type { HydratedSpaceSetupProposal } from "@/lib/commands/space-setup";
import { KoladaParams } from "../open-data/_components/dataset-params/kolada";
import { ScbParams } from "../open-data/_components/dataset-params/scb";
import { SocialstyrelsenParams } from "../open-data/_components/dataset-params/socialstyrelsen";
import type { DatasetParamsState } from "../open-data/_components/dataset-params/types";

type EmbeddingModelOption = { id: string; name: string; providerLabel: string };
type WizardStep = 1 | 2 | 3 | 4;
const TOTAL_STEPS = 4;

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
}: {
  /** Controlled by the parent create menu — this dialog has no trigger of its own. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  availableModels: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
}) {
  const router = useRouter();
  const t = useTranslations("SpaceSetup");
  const tCommon = useTranslations("Common");

  const [step, setStep] = useState<WizardStep>(1);
  const [goal, setGoal] = useState("");
  const [suggestedGoal, setSuggestedGoal] = useState("");
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);

  const [proposal, setProposal] = useState<HydratedSpaceSetupProposal | null>(null);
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
    }, 200);
  }

  function applyProposal(p: HydratedSpaceSetupProposal) {
    setProposal(p);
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

  const basicsValid = name.trim().length > 0 && slug.trim().length > 0;
  const incompleteDataset = [...selectedDatasets].some((id) => !datasetParams[id]?.complete);

  function goNext() {
    if (step === 1) return void suggestAndAdvance();
    if (step === 2 && !basicsValid) return;
    setStep((step + 1) as WizardStep);
  }

  async function onApply() {
    if (!proposal) return;
    setApplying(true);
    try {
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
      router.push(`/collections/${result.slug}`);
      router.refresh();
      reset();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("applyError"));
    } finally {
      setApplying(false);
    }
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
                        {proposal.existingMatches.map((m) => (
                          <li key={m.slug} className="flex items-start gap-2 text-sm">
                            <Badge variant="secondary" className="mt-0.5 shrink-0">
                              {t(`relevance.${m.relevance}`)}
                            </Badge>
                            <span>
                              <Link
                                href={`/collections/${m.slug}`}
                                className="font-medium underline-offset-4 hover:underline"
                              >
                                {m.name}
                              </Link>{" "}
                              <span className="text-muted-foreground">— {m.reason}</span>
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="grid gap-1.5">
                    <Label htmlFor="ss-name">{t("nameLabel")}</Label>
                    <Input id="ss-name" value={name} onChange={(e) => setName(e.target.value)} />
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
                </div>
              ) : null}

              {step === 3 && proposal ? (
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
                            <span className="text-muted-foreground">— {proposal.eservice.url}</span>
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
                    busy || (step === 1 && goal.trim().length < 10) || (step === 2 && !basicsValid)
                  }
                >
                  {step === 1 && loading ? t("suggesting") : t("next")}
                </Button>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
