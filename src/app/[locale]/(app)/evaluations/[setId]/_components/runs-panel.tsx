"use client";

import { useMemo, useState } from "react";
import { useRouter, Link } from "@/i18n/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Play } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { EvalArmOptions, EvalEndpointOption } from "@/lib/eval/arm-options";
import type { ArmRollup, EvalArm, EvalRunSummary, EvalToolKind } from "@/lib/eval/types";
import { formatCost } from "@/lib/format";
import { startEvalRunAction } from "@/app/actions/evaluations";
import { LiveEvalRun } from "./live-eval-run";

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

/** Flattened arm source — a grant (with its reachable endpoints) or a raw endpoint. */
type SourceOption = {
  key: string;
  kind: "grant" | "endpoint";
  id: string;
  name: string;
  endpoints: EvalEndpointOption[];
};

/** Per-arm builder state; the EvalArm is assembled from this at submit. */
type ArmState = {
  sourceKey: string;
  endpointId: string;
  tool: EvalToolKind | "";
  mode: "precise" | "broad";
  topK: number;
};

const emptyArm = (mode: "precise" | "broad"): ArmState => ({
  sourceKey: "",
  endpointId: "",
  tool: "",
  mode,
  topK: 10,
});

function buildArm(state: ArmState): EvalArm | null {
  if (!state.sourceKey || !state.endpointId || !state.tool) return null;
  const [kind, id] = state.sourceKey.split(":") as ["grant" | "endpoint", string];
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
  if (rollup.metricKind === "answer") {
    return rollup.meanAnswerScore != null
      ? `${t("metric.answer")} ${fmt(rollup.meanAnswerScore)}`
      : `${t("metric.citationPrecision")} ${fmt(rollup.meanCitationPrecision)}`;
  }
  return `${t("pAt1")} ${fmt(rollup.meanPrecisionAtK[0])}`;
}

/** Initial arm A — defaulted to the set's origin grant (auto-picking its single endpoint). */
function initialArmA(grants: EvalArmOptions["grants"], defaultGrantId: string | null): ArmState {
  const base = emptyArm("broad");
  if (!defaultGrantId) return base;
  const grant = grants.find((g) => g.id === defaultGrantId);
  if (!grant || grant.endpoints.length === 0) return base;
  return {
    ...base,
    sourceKey: `grant:${grant.id}`,
    endpointId: grant.endpoints.length === 1 ? grant.endpoints[0]!.id : "",
  };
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
  const format = useFormatter();
  const [open, setOpen] = useState(false);
  const [armA, setArmA] = useState<ArmState>(() => initialArmA(armOptions.grants, defaultGrantId));
  const [enableB, setEnableB] = useState(false);
  const [armB, setArmB] = useState<ArmState>(emptyArm("precise"));
  // "" = no judge.
  const [judgeModelId, setJudgeModelId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // Bumped on a new run so the live banner polls immediately.
  const [runSignal, setRunSignal] = useState(0);

  const sources: SourceOption[] = useMemo(() => {
    const grants = armOptions.grants.map((g) => ({
      key: `grant:${g.id}`,
      kind: "grant" as const,
      id: g.id,
      name: g.name,
      endpoints: g.endpoints,
    }));
    const endpoints = armOptions.endpoints.map((e) => ({
      key: `endpoint:${e.id}`,
      kind: "endpoint" as const,
      id: e.id,
      name: e.name,
      endpoints: [e],
    }));
    return [...grants, ...endpoints];
  }, [armOptions]);

  const hasSources = sources.length > 0;

  function resetForm() {
    setArmA(initialArmA(armOptions.grants, defaultGrantId));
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
                      {tTool(run.toolA)}
                      {run.toolB ? ` · ${tTool(run.toolB)}` : ""}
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
        description={t("dialogDescription")}
        onSubmit={onSubmit}
        submitLabel={submitting ? t("starting") : t("start")}
        submitting={submitting}
        submitDisabled={!formValid}
      >
        <ArmBuilder
          idPrefix="arm-a"
          heading={enableB ? t("armA") : undefined}
          sources={sources}
          state={armA}
          onChange={setArmA}
        />

        <label className="flex items-center gap-2">
          <Checkbox checked={enableB} onCheckedChange={(c) => setEnableB(c === true)} />
          <span className="text-sm font-medium">{t("enableBLabel")}</span>
        </label>

        {enableB ? (
          <ArmBuilder
            idPrefix="arm-b"
            heading={t("armB")}
            sources={sources}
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

/** One arm: pick a source (grant/endpoint) → endpoint → tool, plus mode + top_k. */
function ArmBuilder({
  idPrefix,
  heading,
  sources,
  state,
  onChange,
}: {
  idPrefix: string;
  heading?: string;
  sources: SourceOption[];
  state: ArmState;
  onChange: (s: ArmState) => void;
}) {
  const t = useTranslations("Evaluations.detail.runs");
  const tTool = useTranslations("Evaluations.tools");
  const source = sources.find((s) => s.key === state.sourceKey);
  const endpoints = source?.endpoints ?? [];
  const tools = endpoints.find((e) => e.id === state.endpointId)?.tools ?? [];

  function selectSource(key: string) {
    const next = sources.find((s) => s.key === key);
    // Auto-pick the endpoint when there's exactly one (always true for endpoint sources).
    const endpointId = next && next.endpoints.length === 1 ? next.endpoints[0]!.id : "";
    onChange({ ...state, sourceKey: key, endpointId, tool: "" });
  }

  return (
    <div className="grid gap-3">
      {heading ? (
        <div className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase">
          {heading}
        </div>
      ) : null}

      <div className="grid gap-2">
        <Label htmlFor={`${idPrefix}-source`}>{t("sourceLabel")}</Label>
        <Select value={state.sourceKey} onValueChange={(v) => v && selectSource(v)}>
          <SelectTrigger id={`${idPrefix}-source`} className="w-full">
            <SelectValue placeholder={t("sourcePlaceholder")}>
              {(value: unknown) => {
                const s = sources.find((o) => o.key === value);
                return s ? `${t(`sourceKind.${s.kind}`)} · ${s.name}` : t("sourcePlaceholder");
              }}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {sources.map((s) => (
              <SelectItem key={s.key} value={s.key}>
                {t(`sourceKind.${s.kind}`)} · {s.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {source && endpoints.length > 1 ? (
        <div className="grid gap-2">
          <Label htmlFor={`${idPrefix}-endpoint`}>{t("endpointLabel")}</Label>
          <Select
            value={state.endpointId}
            onValueChange={(v) => v && onChange({ ...state, endpointId: v, tool: "" })}
          >
            <SelectTrigger id={`${idPrefix}-endpoint`} className="w-full">
              <SelectValue placeholder={t("endpointPlaceholder")}>
                {(value: unknown) =>
                  endpoints.find((e) => e.id === value)?.name ?? t("endpointPlaceholder")
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {endpoints.map((e) => (
                <SelectItem key={e.id} value={e.id}>
                  {e.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      <div className="grid gap-2">
        <Label htmlFor={`${idPrefix}-tool`}>{t("toolLabel")}</Label>
        <Select
          value={state.tool}
          onValueChange={(v) => v && onChange({ ...state, tool: v as EvalToolKind })}
          disabled={!state.endpointId}
        >
          <SelectTrigger id={`${idPrefix}-tool`} className="w-full">
            <SelectValue placeholder={t("toolPlaceholder")}>
              {(value: unknown) => (value ? tTool(value as EvalToolKind) : t("toolPlaceholder"))}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {tools.map((tool) => (
              <SelectItem key={tool} value={tool}>
                {tTool(tool)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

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
            onChange({ ...state, topK: Math.max(1, Math.min(25, Number(e.target.value) || 1)) })
          }
        />
      </div>
    </div>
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
