"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { listRunsWithCountsAction } from "@/app/actions/sources";
import type { CrawlRunRow } from "@/lib/providers/types";
import type { RunCost, RunPageCounts } from "@/lib/sources/crawl-runs";

export type RunWithCounts = CrawlRunRow & {
  counts: RunPageCounts | null;
  cost: RunCost | null;
};

type RunPollValue = {
  runs: RunWithCounts[];
  /**
   * Restart the poll loop immediately — re-fetch now and re-evaluate the
   * cadence. Call after triggering or cancelling a run so the UI reacts at once
   * instead of waiting up to 30 s for the idle-cadence tick.
   */
  refreshNow: () => void;
};

const RunPollContext = createContext<RunPollValue | null>(null);

/**
 * Single poll loop for a source's crawl runs, lifted out of the recent-runs
 * table so the first-fold live-progress widget and the table below can share
 * one source of truth (and one `router.refresh()` driver) instead of each
 * polling `listRunsWithCountsAction` independently.
 *
 * Cadence: 5 s while any run is queued/running, 10 s otherwise. A run starting
 * or finishing triggers `router.refresh()` so the server-rendered tiles,
 * header pill, and action buttons pick up the new state.
 *
 * Polling pauses while the tab is hidden (nobody's watching) and catches up
 * with an immediate poll when it becomes visible again.
 */
export function RunPollProvider({
  sourceId,
  children,
}: {
  sourceId: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [runs, setRuns] = useState<RunWithCounts[]>([]);
  // Bumping `tick` re-runs the poll effect: it tears down the current timer and
  // fires a fresh poll() immediately, so a just-triggered run shows up at once
  // and the cadence flips to 5 s without waiting out the idle-cadence timeout.
  const [tick, setTick] = useState(0);
  const refreshNow = useCallback(() => setTick((t) => t + 1), []);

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
        const next = await listRunsWithCountsAction(sourceId);
        if (!alive) return;
        setRuns(next);
        const active = next.some((r) => r.status === "queued" || r.status === "running");
        if (active || (wasActive && !active)) router.refresh();
        wasActive = active;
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
        poll(); // catch up immediately when the tab comes back
      }
    }
    document.addEventListener("visibilitychange", onVisibility);
    poll();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [sourceId, router, tick]);

  return <RunPollContext.Provider value={{ runs, refreshNow }}>{children}</RunPollContext.Provider>;
}

export function useRunPoll(): RunPollValue {
  const value = useContext(RunPollContext);
  if (!value) throw new Error("useRunPoll must be used within a RunPollProvider");
  return value;
}
