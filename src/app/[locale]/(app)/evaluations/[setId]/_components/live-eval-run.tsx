"use client";

import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { CircleCheck, Loader2, X } from "lucide-react";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ProgressBar } from "@/app/[locale]/(app)/_components/run-progress-parts";
import type { EvalRunProgress, EvalRunStatus } from "@/lib/eval/types";
import { cancelEvalRunAction, latestEvalRunAction } from "@/app/actions/evaluations";

const STATUS_VARIANT: Record<EvalRunStatus, "soft" | "success" | "warning" | "destructive"> = {
  queued: "soft",
  running: "soft",
  completed: "success",
  failed: "destructive",
  cancelled: "warning",
};

/**
 * Live-progress banner for the set's Runs tab — mirrors the crawls
 * `LiveRunProgress`. Polls the set's most recent run and shows a progress bar
 * (results written / questions × arms). It shows the run the moment it's queued
 * (the `signal` prop bumps on a new run so we poll at once instead of waiting
 * out the cadence) and lingers in a terminal state once a watched run finishes
 * — a green/full bar — clearing only on a hard reload. Renders nothing when the
 * set has no run we've watched. Self-polling: 5 s while active, 10 s otherwise,
 * paused while the tab is hidden.
 */
export function LiveEvalRun({ setId, signal }: { setId: string; signal: number }) {
  const t = useTranslations("Evaluations.detail.runs");
  const format = useFormatter();
  const router = useRouter();
  const [latest, setLatest] = useState<EvalRunProgress | null>(null);
  const [trackedId, setTrackedId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    let alive = true;
    let wasActive = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    function schedule(ms: number) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(poll, ms);
    }
    async function poll() {
      if (document.hidden) return; // resumed by the visibility handler
      try {
        const next = await latestEvalRunAction(setId);
        if (!alive) return;
        setLatest(next);
        const active = next?.status === "queued" || next?.status === "running";
        if (active || (wasActive && !active)) router.refresh(); // started / finished
        wasActive = !!active;
        schedule(active ? 5_000 : 10_000);
      } catch {
        if (alive) schedule(10_000);
      }
    }
    function onVisibility() {
      if (document.hidden) {
        if (timer) clearTimeout(timer);
        timer = null;
      } else {
        poll();
      }
    }
    document.addEventListener("visibilitychange", onVisibility);
    poll();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // `signal` bumps when a run is started so the effect re-runs and polls now.
  }, [setId, signal, router]);

  const active =
    latest && (latest.status === "queued" || latest.status === "running") ? latest : null;
  // Remember the run we're watching. Setting state during render (guarded so it
  // converges) is React's documented "store info from previous renders" pattern;
  // it lets the banner linger on the terminal state of a run we saw go active.
  if (active && active.runId !== trackedId) setTrackedId(active.runId);

  const run = active ?? (latest && latest.runId === trackedId ? latest : null);
  if (!run) return null;

  const { status, done, total } = run;
  const cancellable = status === "queued" || status === "running";

  async function onCancel(runId: string) {
    setCancelling(true);
    try {
      await cancelEvalRunAction({ runId, setId });
      router.refresh();
    } catch (err) {
      // Localized headline; the server detail rides along as the description.
      toast.error(t("live.cancelError"), {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setCancelling(false);
    }
  }

  const running = status === "running";
  const indeterminate = status === "queued" || (running && total === 0);
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;

  let fillPct = pct;
  let fillClass = "bg-brand";
  if (status === "completed") {
    fillPct = 100;
    fillClass = "bg-success";
  } else if (status === "failed") {
    fillClass = "bg-destructive";
  } else if (status === "cancelled") {
    fillClass = "bg-muted-foreground/50";
  }

  return (
    <Card className="grid gap-3 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {running || status === "queued" ? (
          <Loader2 className="text-brand size-4 animate-spin" aria-hidden />
        ) : status === "completed" ? (
          <CircleCheck
            className="text-success animate-in fade-in zoom-in size-4 duration-500"
            aria-hidden
          />
        ) : null}
        <Badge variant={STATUS_VARIANT[status]} className="text-[10px]">
          {t(`status.${status}`)}
        </Badge>
        {cancellable ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:text-destructive ml-auto"
            disabled={cancelling}
            onClick={() => void onCancel(run.runId)}
          >
            <X className="size-3.5" />
            {t("live.cancel")}
          </Button>
        ) : null}
      </div>

      <div className="grid gap-1">
        <ProgressBar
          indeterminate={indeterminate}
          fillPct={fillPct}
          fillClass={fillClass}
          ariaText={t("live.resultsLabel")}
        />
        <div className="text-muted-foreground font-mono text-[11px]">
          {`${format.number(done)}/${format.number(total)}${
            !indeterminate && running ? ` · ${pct}%` : ""
          }`}
        </div>
      </div>
    </Card>
  );
}
