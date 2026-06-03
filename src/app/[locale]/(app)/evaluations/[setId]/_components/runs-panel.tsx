"use client";

import { useState } from "react";
import { useRouter, Link } from "@/i18n/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Play } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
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
import type { EvalRunSummary } from "@/lib/eval/types";
import { formatCost } from "@/lib/format";
import { startEvalRunAction } from "@/app/actions/evaluations";
import { LiveEvalRun } from "./live-eval-run";

type RunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export type RunView = {
  id: string;
  status: RunStatus;
  hasB: boolean;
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

export function RunsPanel({
  setId,
  canRun,
  runs,
  judgeModels,
}: {
  setId: string;
  canRun: boolean;
  runs: RunView[];
  judgeModels: { id: string; name: string }[];
}) {
  const router = useRouter();
  const t = useTranslations("Evaluations.detail.runs");
  const format = useFormatter();
  const [open, setOpen] = useState(false);
  const [modeA, setModeA] = useState<"precise" | "broad">("broad");
  const [topKA, setTopKA] = useState(10);
  const [enableB, setEnableB] = useState(false);
  const [modeB, setModeB] = useState<"precise" | "broad">("precise");
  const [topKB, setTopKB] = useState(10);
  // "" = no judge (positional metrics only).
  const [judgeModelId, setJudgeModelId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // Bumped on a new run so the live banner polls immediately (shows it at once).
  const [runSignal, setRunSignal] = useState(0);

  function resetForm() {
    setModeA("broad");
    setTopKA(10);
    setEnableB(false);
    setModeB("precise");
    setTopKB(10);
    setJudgeModelId("");
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await startEvalRunAction({
        evalSetId: setId,
        configA: { mode: modeA, topK: topKA },
        configB: enableB ? { mode: modeB, topK: topKB } : null,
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
        <Button size="sm" className="shrink-0" onClick={() => setOpen(true)} disabled={!canRun}>
          <Play className="size-3.5" />
          {t("newRun")}
        </Button>
      </div>

      <LiveEvalRun setId={setId} signal={runSignal} />

      {runs.length === 0 ? (
        <EmptyState
          size="sm"
          title={t("emptyTitle")}
          description={canRun ? t("emptyDescription") : t("emptyNoQuestions")}
        />
      ) : (
        <div className="grid gap-2">
          {runs.map((run) => {
            const p = run.summary?.a.meanPrecisionAtK;
            const pAt1 = p && p.length > 0 ? p[0] : null;
            return (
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
                    <div className="flex items-center gap-2">
                      <Badge variant={STATUS_VARIANT[run.status]} className="text-[10px]">
                        {t(`status.${run.status}`)}
                      </Badge>
                      {run.hasB ? (
                        <Badge variant="outline" className="font-mono text-[10px]">
                          A/B
                        </Badge>
                      ) : null}
                      {run.summary?.judgeFailures ? (
                        <Badge variant="warning" className="text-[10px]">
                          {t("judgeFailedBadge", { count: run.summary.judgeFailures })}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                  <div className="text-muted-foreground grid shrink-0 justify-items-end gap-0.5 text-right font-mono text-[12px]">
                    {run.summary ? (
                      <span>
                        {t("pAt1")}{" "}
                        {pAt1 != null ? format.number(pAt1, { maximumFractionDigits: 2 }) : "—"}
                      </span>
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
            );
          })}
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
      >
        <ConfigFields
          idPrefix="run-a"
          heading={enableB ? t("configA") : undefined}
          mode={modeA}
          onMode={setModeA}
          topK={topKA}
          onTopK={setTopKA}
        />

        <label className="flex items-center gap-2">
          <Checkbox checked={enableB} onCheckedChange={(c) => setEnableB(c === true)} />
          <span className="text-sm font-medium">{t("enableBLabel")}</span>
        </label>

        {enableB ? (
          <ConfigFields
            idPrefix="run-b"
            heading={t("configB")}
            mode={modeB}
            onMode={setModeB}
            topK={topKB}
            onTopK={setTopKB}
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

/** One retrieval config's fields (mode + top_k). Reused for arm A and arm B. */
function ConfigFields({
  idPrefix,
  heading,
  mode,
  onMode,
  topK,
  onTopK,
}: {
  idPrefix: string;
  heading?: string;
  mode: "precise" | "broad";
  onMode: (m: "precise" | "broad") => void;
  topK: number;
  onTopK: (k: number) => void;
}) {
  const t = useTranslations("Evaluations.detail.runs");
  return (
    <div className="grid gap-3">
      {heading ? (
        <div className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase">
          {heading}
        </div>
      ) : null}
      <div className="grid gap-2">
        <Label htmlFor={`${idPrefix}-mode`}>{t("modeLabel")}</Label>
        <Select value={mode} onValueChange={(v) => v && onMode(v as "precise" | "broad")}>
          <SelectTrigger id={`${idPrefix}-mode`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="broad">{t("mode.broad")}</SelectItem>
            <SelectItem value="precise">{t("mode.precise")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${idPrefix}-topk`}>{t("topKLabel")}</Label>
        <Input
          id={`${idPrefix}-topk`}
          type="number"
          min={1}
          max={25}
          value={topK}
          onChange={(e) => onTopK(Math.max(1, Math.min(25, Number(e.target.value) || 1)))}
        />
      </div>
    </div>
  );
}
