"use client";

import { useEffect, useState } from "react";
import { formatDuration } from "@/lib/format";
import type { CrawlRunRow } from "@/lib/providers/types";

/**
 * Elapsed wall-clock for a crawl run. Live-ticks every second while the run is
 * running; freezes at the final duration once finished. Shared by the
 * recent-runs table and the first-fold live-progress widget so both read the
 * same locale-styled format (see `@/lib/format`).
 */
export function RunDuration({ run }: { run: CrawlRunRow }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (run.status !== "running" || !run.startedAt) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [run.status, run.startedAt]);

  if (!run.startedAt) return <span className="text-muted-foreground">—</span>;

  if (run.status === "running") {
    return <span>{formatDuration(now - new Date(run.startedAt).getTime())}</span>;
  }

  if (run.finishedAt) {
    return (
      <span>
        {formatDuration(new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime())}
      </span>
    );
  }

  return <span className="text-muted-foreground">—</span>;
}
