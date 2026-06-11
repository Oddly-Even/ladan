/**
 * Pure-logic coverage for `computeSourceHealth` — focused on the manual
 * (auto_refresh = false) path: a manual source is crawled only on demand, so a
 * long-past `nextRefreshAt` is expected and must never be flagged "overdue".
 * Plus the paused path: a paused source is never attention-worthy, no matter
 * how stale its schedule or how long a leftover run has been "running".
 */
import { describe, expect, it } from "vitest";

import { computeSourceHealth } from "@/lib/health/source-health";
import type { CrawlRunRow } from "@/lib/providers/types";

const HOUR = 60 * 60_000;

describe("computeSourceHealth — manual sources", () => {
  it("flags a scheduled source whose nextRefreshAt is long past as overdue", () => {
    const health = computeSourceHealth({
      source: {
        refreshIntervalMinutes: 1440,
        nextRefreshAt: new Date(Date.now() - 48 * HOUR),
        autoRefresh: true,
        paused: false,
      },
      lastRun: null,
      runningRun: null,
      p95DurationMs: null,
    });
    expect(health.kind).toBe("overdue");
  });

  it("never flags a manual source as overdue, no matter how stale nextRefreshAt is", () => {
    const health = computeSourceHealth({
      source: {
        refreshIntervalMinutes: 1440,
        nextRefreshAt: new Date(Date.now() - 48 * HOUR),
        autoRefresh: false,
        paused: false,
      },
      lastRun: null,
      runningRun: null,
      p95DurationMs: null,
    });
    // A manual source that hasn't run yet is "never-run", not "overdue".
    expect(health.kind).toBe("never-run");
  });
});

describe("computeSourceHealth — paused sources", () => {
  it("classifies a paused scheduled source with a long-past nextRefreshAt as paused, not overdue", () => {
    const health = computeSourceHealth({
      source: {
        refreshIntervalMinutes: 1440,
        nextRefreshAt: new Date(Date.now() - 48 * HOUR),
        autoRefresh: true,
        paused: true,
      },
      lastRun: null,
      runningRun: null,
      p95DurationMs: null,
    });
    expect(health.kind).toBe("paused");
  });

  it("paused wins over stuck: a leftover long-running run on a paused source stays paused", () => {
    const runningRun = {
      status: "running",
      startedAt: new Date(Date.now() - 10 * HOUR),
    } as CrawlRunRow;
    const health = computeSourceHealth({
      source: {
        refreshIntervalMinutes: 1440,
        nextRefreshAt: new Date(Date.now() - 48 * HOUR),
        autoRefresh: true,
        paused: true,
      },
      lastRun: null,
      runningRun,
      p95DurationMs: 60_000,
    });
    expect(health.kind).toBe("paused");
  });
});
