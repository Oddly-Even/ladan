"use client";

import { useState } from "react";
import { useRouter, Link } from "@/i18n/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Play } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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
import { startEvalRunAction } from "@/app/actions/evaluations";

type RunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export type RunView = {
  id: string;
  status: RunStatus;
  hasB: boolean;
  hasJudge: boolean;
  summary: EvalRunSummary | null;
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
}: {
  setId: string;
  canRun: boolean;
  runs: RunView[];
}) {
  const router = useRouter();
  const t = useTranslations("Evaluations.detail.runs");
  const format = useFormatter();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"precise" | "broad">("broad");
  const [topK, setTopK] = useState(10);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await startEvalRunAction({
        evalSetId: setId,
        configA: { mode, topK },
      });
      toast.success(t("toastStarted"));
      router.refresh();
      setOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastError"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="grid gap-4">
      <div className="flex justify-end">
        <Button size="sm" onClick={() => setOpen(true)} disabled={!canRun}>
          <Play className="size-3.5" />
          {t("newRun")}
        </Button>
      </div>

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
              <Card key={run.id} className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="grid min-w-0 gap-1">
                  <Link
                    href={`/evaluations/${setId}/runs/${run.id}`}
                    className="text-foreground hover:text-brand text-[13px] font-medium underline-offset-4 hover:underline"
                  >
                    {format.dateTime(new Date(run.createdAt), {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </Link>
                  <div className="flex items-center gap-2">
                    <Badge variant={STATUS_VARIANT[run.status]} className="text-[10px]">
                      {t(`status.${run.status}`)}
                    </Badge>
                    {run.hasB ? (
                      <Badge variant="outline" className="font-mono text-[10px]">
                        A/B
                      </Badge>
                    ) : null}
                  </div>
                </div>
                <div className="text-muted-foreground shrink-0 text-right font-mono text-[12px]">
                  {run.summary ? (
                    <span>
                      {t("pAt1")}{" "}
                      {pAt1 != null ? format.number(pAt1, { maximumFractionDigits: 2 }) : "—"}
                    </span>
                  ) : (
                    <span>—</span>
                  )}
                </div>
              </Card>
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
        <div className="grid gap-2">
          <Label htmlFor="run-mode">{t("modeLabel")}</Label>
          <Select value={mode} onValueChange={(v) => v && setMode(v as "precise" | "broad")}>
            <SelectTrigger id="run-mode" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="broad">{t("mode.broad")}</SelectItem>
              <SelectItem value="precise">{t("mode.precise")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="run-topk">{t("topKLabel")}</Label>
          <Input
            id="run-topk"
            type="number"
            min={1}
            max={25}
            value={topK}
            onChange={(e) => setTopK(Math.max(1, Math.min(25, Number(e.target.value) || 1)))}
          />
        </div>
      </FormDialog>
    </div>
  );
}
