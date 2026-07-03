"use client";

import { useMemo, useState } from "react";
import { useRouter, Link } from "@/i18n/navigation";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { ChevronRight, Play } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { EvalArmOptions, EvalEndpointOption } from "@/lib/eval/arm-options";
import type { ArmRollup, EvalArm, EvalRunSummary, EvalToolKind } from "@/lib/eval/types";
// Pure locale-keyed data (no server imports) — safe in a client component.
import { operatorToolDescription } from "@/lib/mcp/i18n/tool-descriptions";
import { formatCost } from "@/lib/format";
import { getGrantSteeringPromptAction, startEvalRunAction } from "@/app/actions/evaluations";
import { LiveEvalRun } from "./live-eval-run";
import type { AppLocale } from "@/i18n/routing";

type RunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export type RunView = {
  id: string;
  status: RunStatus;
  toolA: EvalToolKind;
  toolB: EvalToolKind | null;
  hasJudge: boolean;
  summary: EvalRunSummary | null;
  cost: { costTotal: number; currency: string } | null;
  createdAt: string;
};

const STATUS_VARIANT: Record<
  RunStatus,
  "soft" | "success" | "warning" | "destructive" | "outline"
> = {
  queued: "outline",
  running: "soft",
  completed: "success",
  failed: "destructive",
  cancelled: "warning",
};

/**
 * One runnable target — a (grant, endpoint) pair or a raw endpoint — flattened
 * so the operator picks in ONE select instead of grant→endpoint. The endpoint
 * name only appears in the label when a grant reaches more than one endpoint
 * (the disambiguation case); normally the operator just sees the access name.
 */
type TargetOption = {
  /**
   * Assistant mode: `grant:<grantId>` (the grant IS the scope — no endpoint).
   * Direct mode: `grant:<grantId>:<endpointId>` or `endpoint:<endpointId>`.
   * `buildArm` reads parts [0]/[1].
   */
  key: string;
  kind: "grant" | "endpoint";
  grantId: string | null;
  /** The grant's (or raw endpoint's) own name — the option's first line. */
  name: string;
  /**
   * Endpoint name for the option's explicit second line, set only when a
   * DIRECT-mode grant reaches several endpoints. Rendered as "Endpoint · <name>"
   * so the operator can tell WHICH part of the pair is the access and which is
   * the endpoint (a bare "sdf — Kents musik" reads as anything).
   */
  endpointDetail: string | null;
  /** The endpoint whose tool config a direct arm drives. Null for assistant targets. */
  endpoint: EvalEndpointOption | null;
};

/**
 * The tool kinds `Evaluations.tools` has labels for. Label lookups fall back
 * to the raw value for anything else — a stray value must render as text, not
 * crash the page with MISSING_MESSAGE.
 */
const EVAL_TOOL_LABEL_KINDS: ReadonlySet<string> = new Set([
  "search_knowledge",
  "deep_retrieve",
  "overview",
  "deep_research",
  "assistant_chat",
]);

/**
 * What the operator wants to test — the outcome-first choice that opens the
 * dialog. `assistant` simulates the chat host over a grant (assistant_chat);
 * `direct` drives one retrieval tool with the question as the query.
 */
type RunPurpose = "assistant" | "direct";

/** Per-arm builder state; the EvalArm is assembled from this at submit. */
type ArmState = {
  sourceKey: string;
  endpointId: string;
  tool: EvalToolKind | "";
  mode: "precise" | "broad";
  topK: number;
  // assistant_chat fields
  hostModelId: string;
  exposure: "flat" | "discovery";
  promptMode: "real" | "custom";
  promptOverride: string;
  maxSteps: number;
};

const emptyArm = (mode: "precise" | "broad"): ArmState => ({
  sourceKey: "",
  endpointId: "",
  tool: "",
  mode,
  topK: 10,
  hostModelId: "",
  exposure: "flat",
  promptMode: "real",
  promptOverride: "",
  maxSteps: 12,
});

function buildArm(state: ArmState): EvalArm | null {
  if (!state.sourceKey || !state.tool) return null;
  const [kind, id] = state.sourceKey.split(":") as ["grant" | "endpoint", string];
  if (state.tool === "assistant_chat") {
    // Grant-only + a host model; no endpoint — the grant is the whole scope.
    if (kind !== "grant" || !state.hostModelId) return null;
    if (state.promptMode === "custom" && !state.promptOverride.trim()) return null;
    return {
      source: { kind: "grant", apiKeyId: id },
      tool: state.tool,
      assistant: {
        hostCompletionModelId: state.hostModelId,
        exposure: state.exposure,
        steeringPromptOverride: state.promptMode === "custom" ? state.promptOverride : null,
        maxSteps: state.maxSteps,
      },
    };
  }
  if (!state.endpointId) return null;
  const source: EvalArm["source"] =
    kind === "grant"
      ? { kind: "grant", apiKeyId: id, mcpServerId: state.endpointId }
      : { kind: "endpoint", mcpServerId: state.endpointId };
  return {
    source,
    tool: state.tool,
    params: {
      topK: state.topK,
      ...(state.tool === "search_knowledge" ? { mode: state.mode } : {}),
    },
  };
}

/** Union-safe primary metric for a run card, by the arm's metric family. */
function headlineMetric(
  rollup: ArmRollup,
  format: ReturnType<typeof useFormatter>,
  t: ReturnType<typeof useTranslations>,
): string {
  const fmt = (v: number | undefined) =>
    v != null ? format.number(v, { maximumFractionDigits: 2 }) : "—";
  if (rollup.metricKind === "toolflow") {
    return rollup.routingAccuracy != null
      ? `${t("metric.routing")} ${fmt(rollup.routingAccuracy)}`
      : `${t("metric.toolCallRate")} ${fmt(rollup.toolCallRate)}`;
  }
  if (rollup.metricKind === "answer") {
    return rollup.meanAnswerScore != null
      ? `${t("metric.answer")} ${fmt(rollup.meanAnswerScore)}`
      : `${t("metric.citationPrecision")} ${fmt(rollup.meanCitationPrecision)}`;
  }
  return `${t("pAt1")} ${fmt(rollup.meanPrecisionAtK[0])}`;
}

/**
 * Initial arm A for a purpose — defaulted to the set's origin grant (falling
 * back to the first grant for assistant runs, which are grant-only). Assistant
 * arms are grant-level (no endpoint); direct arms preselect only when the
 * grant reaches exactly one endpoint — with several, the operator picks the
 * flattened "grant — endpoint" option explicitly.
 */
function initialArmA(
  purpose: RunPurpose,
  grants: EvalArmOptions["grants"],
  defaultGrantId: string | null,
  completionModels: { id: string }[],
): ArmState {
  const base = emptyArm("broad");
  const grant =
    grants.find((g) => g.id === defaultGrantId) ??
    (purpose === "assistant" ? grants[0] : undefined);
  if (purpose === "assistant") {
    return {
      ...base,
      ...(grant ? { sourceKey: `grant:${grant.id}` } : {}),
      tool: "assistant_chat",
      hostModelId: completionModels.length === 1 ? completionModels[0]!.id : "",
    };
  }
  const soleEndpoint = grant && grant.endpoints.length === 1 ? grant.endpoints[0]! : null;
  return grant && soleEndpoint
    ? { ...base, sourceKey: `grant:${grant.id}:${soleEndpoint.id}`, endpointId: soleEndpoint.id }
    : base;
}

export function RunsPanel({
  setId,
  canRun,
  incompleteFacitCount = 0,
  runs,
  judgeModels,
  armOptions,
  defaultGrantId,
}: {
  setId: string;
  canRun: boolean;
  /** Questions still missing expected sources — surfaced as an inline hint by
   *  the run CTA (doesn't gate the run; the readiness banner is the warning). */
  incompleteFacitCount?: number;
  runs: RunView[];
  judgeModels: { id: string; name: string }[];
  armOptions: EvalArmOptions;
  defaultGrantId: string | null;
}) {
  const router = useRouter();
  const t = useTranslations("Evaluations.detail.runs");
  const tTool = useTranslations("Evaluations.tools");
  // Total label lookup — a stray/legacy value renders as text instead of
  // crashing the page with MISSING_MESSAGE.
  const toolLabel = (kind: string) => (EVAL_TOOL_LABEL_KINDS.has(kind) ? tTool(kind) : kind);
  const format = useFormatter();
  const [open, setOpen] = useState(false);
  // Assistant runs need a grant; default to the outcome most operators come
  // for (test the integration) whenever one exists.
  const canAssistant = armOptions.grants.length > 0;
  const initialPurpose: RunPurpose = canAssistant ? "assistant" : "direct";
  const [purpose, setPurpose] = useState<RunPurpose>(initialPurpose);
  const [armA, setArmA] = useState<ArmState>(() =>
    initialArmA(initialPurpose, armOptions.grants, defaultGrantId, judgeModels),
  );
  const [enableB, setEnableB] = useState(false);
  const [armB, setArmB] = useState<ArmState>(emptyArm("precise"));
  // "" = no judge.
  const [judgeModelId, setJudgeModelId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // Bumped on a new run so the live banner polls immediately.
  const [runSignal, setRunSignal] = useState(0);

  const { assistantTargets, directTargets } = useMemo(() => {
    // Assistant mode: one target per grant — the grant IS the scope (the
    // simulated host gets everything the grant can reach, like the real
    // integration), so no endpoint appears anywhere.
    const assistantTargets: TargetOption[] = armOptions.grants.map((g) => ({
      key: `grant:${g.id}`,
      kind: "grant" as const,
      grantId: g.id,
      name: g.name,
      endpointDetail: null,
      endpoint: null,
    }));
    // Direct mode drives ONE endpoint's tool config, so grants flatten to
    // (grant, endpoint) pairs; the explicit endpoint line appears only when a
    // grant reaches several.
    const grantPairs: TargetOption[] = armOptions.grants.flatMap((g) =>
      g.endpoints.map((e) => ({
        key: `grant:${g.id}:${e.id}`,
        kind: "grant" as const,
        grantId: g.id,
        name: g.name,
        endpointDetail: g.endpoints.length > 1 ? e.name : null,
        endpoint: e,
      })),
    );
    const endpoints: TargetOption[] = armOptions.endpoints.map((e) => ({
      key: `endpoint:${e.id}`,
      kind: "endpoint" as const,
      grantId: null,
      name: e.name,
      endpointDetail: null,
      endpoint: e,
    }));
    return { assistantTargets, directTargets: [...grantPairs, ...endpoints] };
  }, [armOptions]);
  const targets = purpose === "assistant" ? assistantTargets : directTargets;

  const hasSources = directTargets.length > 0 || assistantTargets.length > 0;

  function selectPurpose(next: RunPurpose) {
    setPurpose(next);
    // Purposes render different fields — restart both arms from that purpose's defaults.
    setArmA(initialArmA(next, armOptions.grants, defaultGrantId, judgeModels));
    setEnableB(false);
    setArmB(emptyArm("precise"));
  }

  function toggleArmB(on: boolean) {
    setEnableB(on);
    // Start the variant FROM arm A so the operator only changes the one knob
    // under comparison (a fresh empty form invites accidental multi-variable A/Bs).
    if (on) setArmB({ ...armA });
  }

  function resetForm() {
    setPurpose(initialPurpose);
    setArmA(initialArmA(initialPurpose, armOptions.grants, defaultGrantId, judgeModels));
    setEnableB(false);
    setArmB(emptyArm("precise"));
    setJudgeModelId("");
  }

  const builtA = buildArm(armA);
  const builtB = enableB ? buildArm(armB) : null;
  const formValid = builtA != null && (!enableB || builtB != null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!builtA) return;
    setSubmitting(true);
    try {
      await startEvalRunAction({
        evalSetId: setId,
        armA: builtA,
        armB: builtB,
        judgeCompletionModelId: judgeModelId || null,
      });
      toast.success(t("toastStarted"));
      setRunSignal((s) => s + 1);
      router.refresh();
      setOpen(false);
      setTimeout(resetForm, 200);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastError"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="grid gap-4">
      <div className="flex items-start justify-between gap-4">
        <p className="text-muted-foreground max-w-2xl text-[13px] leading-5">{t("intro")}</p>
        <Button
          size="sm"
          className="shrink-0"
          onClick={() => setOpen(true)}
          disabled={!canRun || !hasSources}
        >
          <Play className="size-3.5" />
          {t("newRun")}
        </Button>
      </div>

      <LiveEvalRun setId={setId} signal={runSignal} />

      {runs.length === 0 ? (
        // Guided empty-state: preview the metrics a run computes (faded bars) and
        // offer the run as a primary action, gated on a complete set-up with the
        // blocking reason shown inline.
        <div className="flex flex-col items-center gap-6 py-10 text-center">
          <div className="grid gap-1.5">
            <h3 className="text-foreground text-base font-medium">{t("emptyTitle")}</h3>
            <p className="text-muted-foreground mx-auto max-w-md text-[13px] leading-5">
              {t("emptyDescription")}
            </p>
          </div>
          <MetricPreview
            labels={[t("pAt1"), t("mrr"), t("ndcg"), t("judge")]}
            ariaLabel={t("emptyMetricsAria")}
          />
          <div className="grid justify-items-center gap-2">
            <Button onClick={() => setOpen(true)} disabled={!canRun || !hasSources}>
              <Play className="size-3.5" />
              {t("newRun")}
            </Button>
            {!canRun || !hasSources ? (
              <p className="text-muted-foreground text-[12px]">
                {!canRun ? t("emptyNoQuestions") : t("emptyNoSources")}
              </p>
            ) : incompleteFacitCount > 0 ? (
              <p className="text-warning text-[12px]">{t("emptyIncompleteFacit")}</p>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="grid gap-2">
          {runs.map((run) => (
            <Link
              key={run.id}
              href={`/evaluations/${setId}/runs/${run.id}`}
              className="focus-visible:ring-brand-ring block rounded-xl focus-visible:ring-2 focus-visible:outline-none"
            >
              <Card interactive className="flex-row items-center justify-between gap-4 px-4 py-3">
                <div className="grid min-w-0 gap-1">
                  <span className="text-foreground text-[13px] font-medium">
                    {format.dateTime(new Date(run.createdAt), {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={STATUS_VARIANT[run.status]} className="text-[10px]">
                      {t(`status.${run.status}`)}
                    </Badge>
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {toolLabel(run.toolA)}
                      {run.toolB ? ` · ${toolLabel(run.toolB)}` : ""}
                    </Badge>
                    {run.summary?.judgeFailures ? (
                      <Badge variant="warning" className="text-[10px]">
                        {t("judgeFailedBadge", { count: run.summary.judgeFailures })}
                      </Badge>
                    ) : null}
                  </div>
                </div>
                <div className="text-muted-foreground grid shrink-0 justify-items-end gap-0.5 text-right font-mono text-[12px]">
                  {run.summary ? (
                    <span>{headlineMetric(run.summary.a, format, t)}</span>
                  ) : (
                    <span>—</span>
                  )}
                  {run.cost && run.cost.costTotal > 0 ? (
                    <span className="text-[11px]">
                      {formatCost(run.cost.costTotal, run.cost.currency, format)}
                    </span>
                  ) : null}
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}

      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={t("dialogTitle")}
        description={t(`purposeDescription.${purpose}`)}
        contentClassName="sm:max-w-xl"
        onSubmit={onSubmit}
        submitLabel={submitting ? t("starting") : t("start")}
        submitting={submitting}
        submitDisabled={!formValid}
      >
        <div className="grid gap-2">
          <span className="text-sm font-medium">{t("purposeLabel")}</span>
          <RadioGroup
            className="sm:grid-cols-2"
            value={purpose}
            onValueChange={(v) => v && selectPurpose(v as RunPurpose)}
          >
            <RadioGroupCard
              value="assistant"
              disabled={!canAssistant}
              title={t("purpose.assistant.title")}
              description={
                canAssistant
                  ? t("purpose.assistant.description")
                  : t("purpose.assistant.needsGrant")
              }
            />
            <RadioGroupCard
              value="direct"
              title={t("purpose.direct.title")}
              description={t("purpose.direct.description")}
            />
          </RadioGroup>
        </div>

        <ArmBuilder
          idPrefix="arm-a"
          purpose={purpose}
          heading={enableB ? t("armA") : undefined}
          targets={targets}
          completionModels={judgeModels}
          state={armA}
          onChange={setArmA}
        />

        <div className="grid gap-1.5">
          <label className="flex items-center gap-2">
            <Checkbox checked={enableB} onCheckedChange={(c) => toggleArmB(c === true)} />
            <span className="text-sm font-medium">{t("enableBLabel")}</span>
          </label>
          <p className="text-muted-foreground pl-6 text-[11px]">{t(`abHint.${purpose}`)}</p>
        </div>

        {enableB ? (
          <ArmBuilder
            idPrefix="arm-b"
            purpose={purpose}
            heading={t("armB")}
            targets={targets}
            completionModels={judgeModels}
            state={armB}
            onChange={setArmB}
          />
        ) : null}

        <div className="grid gap-2">
          <Label htmlFor="run-judge">{t("judgeLabel")}</Label>
          <Select value={judgeModelId} onValueChange={(v) => setJudgeModelId((v as string) ?? "")}>
            <SelectTrigger id="run-judge" className="w-full">
              <SelectValue placeholder={t("judgeNone")}>
                {(value: unknown) =>
                  judgeModels.find((m) => m.id === value)?.name ?? t("judgeNone")
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="">{t("judgeNone")}</SelectItem>
              {judgeModels.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-[11px]">{t("judgeHint")}</p>
        </div>
      </FormDialog>
    </div>
  );
}

/**
 * One arm, laid out by purpose. Assistant: grant → model → steering prompt,
 * with exposure + max steps under "Avancerat". Direct: source → tool (with a
 * plain-language blurb for the picked tool), mode + top-K under "Avancerat".
 * The steering prompt stays top-level — it's the flagship A/B knob.
 */
function ArmBuilder({
  idPrefix,
  purpose,
  heading,
  targets,
  completionModels,
  state,
  onChange,
}: {
  idPrefix: string;
  purpose: RunPurpose;
  heading?: string;
  targets: TargetOption[];
  completionModels: { id: string; name: string }[];
  state: ArmState;
  onChange: (s: ArmState) => void;
}) {
  const t = useTranslations("Evaluations.detail.runs");
  const tTool = useTranslations("Evaluations.tools");
  const toolLabel = (kind: string) => (EVAL_TOOL_LABEL_KINDS.has(kind) ? tTool(kind) : kind);
  const locale = useLocale() as AppLocale;
  const isAssistant = purpose === "assistant";
  const target = targets.find((o) => o.key === state.sourceKey);
  const tools = (target?.endpoint?.tools ?? []).filter((tool) => tool !== "assistant_chat");
  // First line: the access/endpoint's own name (kind-prefixed in direct mode,
  // where both kinds mix). Second line: the explicit endpoint disambiguator.
  const targetName = (o: TargetOption) =>
    isAssistant ? o.name : `${t(`sourceKind.${o.kind}`)} · ${o.name}`;
  const targetDetail = (o: TargetOption) =>
    o.endpointDetail ? t("targetEndpointDetail", { endpoint: o.endpointDetail }) : null;

  function selectTarget(key: string) {
    const next = targets.find((o) => o.key === key);
    if (!next) return;
    onChange({
      ...state,
      sourceKey: key,
      endpointId: next.endpoint?.id ?? "",
      tool: isAssistant ? "assistant_chat" : "",
    });
  }

  // Switching to "custom variant" prefills the textarea with the grant's REAL
  // generated prompt, so the operator edits from the actual baseline.
  async function selectPromptMode(mode: "real" | "custom") {
    if (mode === "custom" && !state.promptOverride && target?.grantId) {
      try {
        const { prompt } = await getGrantSteeringPromptAction({
          apiKeyId: target.grantId,
          exposure: state.exposure,
          hostCompletionModelId: state.hostModelId || null,
        });
        onChange({ ...state, promptMode: mode, promptOverride: prompt });
        return;
      } catch {
        // Prefill is best-effort; fall through to an empty textarea.
      }
    }
    onChange({ ...state, promptMode: mode });
  }

  // Plain-language blurb for the picked direct tool (client-safe pure data).
  const toolBlurb =
    !isAssistant && state.tool ? operatorToolDescription(state.tool, locale) : undefined;

  return (
    <div className="grid gap-3">
      {heading ? (
        <div className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase">
          {heading}
        </div>
      ) : null}

      <div className="grid gap-2">
        <Label htmlFor={`${idPrefix}-source`}>
          {isAssistant ? t("sourceGrantLabel") : t("sourceLabel")}
        </Label>
        <Select value={state.sourceKey} onValueChange={(v) => v && selectTarget(v)}>
          <SelectTrigger id={`${idPrefix}-source`} className="w-full">
            <SelectValue placeholder={t("sourcePlaceholder")}>
              {(value: unknown) => {
                const o = targets.find((x) => x.key === value);
                if (!o) return t("sourcePlaceholder");
                const detail = targetDetail(o);
                return detail ? `${targetName(o)} — ${detail}` : targetName(o);
              }}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {targets.map((o) => {
              const detail = targetDetail(o);
              return (
                <SelectItem key={o.key} value={o.key}>
                  <span className="grid min-w-0 gap-0.5 py-0.5">
                    <span className="truncate text-[13px]">{targetName(o)}</span>
                    {detail ? (
                      <span className="text-muted-foreground truncate text-[11px]">{detail}</span>
                    ) : null}
                  </span>
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        {isAssistant ? (
          <p className="text-muted-foreground text-[11px]">{t("sourceGrantHint")}</p>
        ) : null}
      </div>

      {isAssistant ? (
        <>
          <div className="grid gap-2">
            <Label htmlFor={`${idPrefix}-host-model`}>{t("hostModelLabel")}</Label>
            <Select
              value={state.hostModelId}
              onValueChange={(v) => v && onChange({ ...state, hostModelId: v as string })}
            >
              <SelectTrigger id={`${idPrefix}-host-model`} className="w-full">
                <SelectValue placeholder={t("hostModelPlaceholder")}>
                  {(value: unknown) =>
                    completionModels.find((m) => m.id === value)?.name ?? t("hostModelPlaceholder")
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {completionModels.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-muted-foreground text-[11px]">{t("hostModelHint")}</p>
          </div>

          <div className="grid gap-2">
            <Label htmlFor={`${idPrefix}-prompt-mode`}>{t("promptLabel")}</Label>
            <Select
              value={state.promptMode}
              onValueChange={(v) => v && selectPromptMode(v as "real" | "custom")}
            >
              <SelectTrigger id={`${idPrefix}-prompt-mode`} className="w-full">
                <SelectValue>
                  {(value: unknown) => t(`promptMode.${value as "real" | "custom"}`)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="real">{t("promptMode.real")}</SelectItem>
                <SelectItem value="custom">{t("promptMode.custom")}</SelectItem>
              </SelectContent>
            </Select>
            {state.promptMode === "custom" ? (
              <Textarea
                aria-label={t("promptTextareaAria")}
                rows={8}
                className="font-mono text-[12px]"
                value={state.promptOverride}
                onChange={(e) => onChange({ ...state, promptOverride: e.target.value })}
              />
            ) : (
              <p className="text-muted-foreground text-[11px]">{t("promptRealHint")}</p>
            )}
          </div>

          <AdvancedSection idPrefix={idPrefix} label={t("advanced")}>
            <div className="grid gap-2">
              <Label htmlFor={`${idPrefix}-exposure`}>{t("exposureLabel")}</Label>
              <Select
                value={state.exposure}
                onValueChange={(v) =>
                  v && onChange({ ...state, exposure: v as "flat" | "discovery" })
                }
              >
                <SelectTrigger id={`${idPrefix}-exposure`} className="w-full">
                  <SelectValue>
                    {(value: unknown) => t(`exposure.${value as "flat" | "discovery"}`)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="flat">{t("exposure.flat")}</SelectItem>
                  <SelectItem value="discovery">{t("exposure.discovery")}</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-muted-foreground text-[11px]">{t("exposureHint")}</p>
            </div>
            <div className="grid gap-2">
              <Label htmlFor={`${idPrefix}-max-steps`}>{t("maxStepsLabel")}</Label>
              <Input
                id={`${idPrefix}-max-steps`}
                type="number"
                min={1}
                max={24}
                value={state.maxSteps}
                onChange={(e) =>
                  onChange({
                    ...state,
                    maxSteps: Math.max(1, Math.min(24, Number(e.target.value) || 1)),
                  })
                }
              />
              <p className="text-muted-foreground text-[11px]">{t("maxStepsHint")}</p>
            </div>
          </AdvancedSection>
        </>
      ) : (
        <>
          <div className="grid gap-2">
            <Label htmlFor={`${idPrefix}-tool`}>{t("toolLabel")}</Label>
            <Select
              value={state.tool}
              onValueChange={(v) => v && onChange({ ...state, tool: v as EvalToolKind })}
              disabled={!state.endpointId}
            >
              <SelectTrigger id={`${idPrefix}-tool`} className="w-full">
                <SelectValue placeholder={t("toolPlaceholder")}>
                  {(value: unknown) => (value ? toolLabel(value as string) : t("toolPlaceholder"))}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {tools.map((tool) => (
                  <SelectItem key={tool} value={tool}>
                    {toolLabel(tool)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {toolBlurb ? <p className="text-muted-foreground text-[11px]">{toolBlurb}</p> : null}
          </div>

          <AdvancedSection idPrefix={idPrefix} label={t("advanced")}>
            {state.tool === "search_knowledge" ? (
              <div className="grid gap-2">
                <Label htmlFor={`${idPrefix}-mode`}>{t("modeLabel")}</Label>
                <Select
                  value={state.mode}
                  onValueChange={(v) => v && onChange({ ...state, mode: v as "precise" | "broad" })}
                >
                  <SelectTrigger id={`${idPrefix}-mode`} className="w-full">
                    {/* Base UI Select.Value renders the raw value — map it to the label. */}
                    <SelectValue>
                      {(value: unknown) => t(`mode.${value as "precise" | "broad"}`)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="broad">{t("mode.broad")}</SelectItem>
                    <SelectItem value="precise">{t("mode.precise")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            <div className="grid gap-2">
              <Label htmlFor={`${idPrefix}-topk`}>{t("topKLabel")}</Label>
              <Input
                id={`${idPrefix}-topk`}
                type="number"
                min={1}
                max={25}
                value={state.topK}
                onChange={(e) =>
                  onChange({
                    ...state,
                    topK: Math.max(1, Math.min(25, Number(e.target.value) || 1)),
                  })
                }
              />
            </div>
          </AdvancedSection>
        </>
      )}
    </div>
  );
}

/** Collapsed disclosure for the technical knobs most runs never touch. */
function AdvancedSection({
  idPrefix,
  label,
  children,
}: {
  idPrefix: string;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <Collapsible id={`${idPrefix}-advanced`}>
      <CollapsibleTrigger className="text-muted-foreground hover:text-foreground group flex items-center gap-1 text-[11px] tracking-wide uppercase">
        <ChevronRight className="size-3 transition-transform group-data-[panel-open]:rotate-90" />
        {label}
      </CollapsibleTrigger>
      <CollapsibleContent className="grid gap-3 pt-2">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/**
 * A faded preview of the metrics a run computes (P@1, MRR, nDCG, AI judge),
 * shown in the runs empty-state so the operator knows what a run yields before
 * starting one. The bar widths are illustrative, not real data.
 */
function MetricPreview({ labels, ariaLabel }: { labels: string[]; ariaLabel: string }) {
  // Illustrative widths — enough variation to read as "scores", clearly faded.
  const widths = ["62%", "48%", "55%", "40%"];
  return (
    <div className="mx-auto grid w-full max-w-sm gap-2" role="img" aria-label={ariaLabel}>
      {labels.map((label, i) => (
        <div key={label} className="flex items-center gap-3">
          <span className="text-muted-foreground w-24 text-left font-mono text-[11px]">
            {label}
          </span>
          <span className="bg-surface-2 h-1.5 flex-1 overflow-hidden rounded-full">
            <span
              className="bg-brand-muted block h-full rounded-full"
              style={{ width: widths[i % widths.length] }}
            />
          </span>
        </div>
      ))}
    </div>
  );
}
