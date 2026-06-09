/**
 * Pure-logic coverage for `computeSourceHealth` — focused on the manual
 * (auto_refresh = false) path: a manual source is crawled only on demand, so a
 * long-past `nextRefreshAt` is expected and must never be flagged "overdue".
 */
import { describe, expect, it } from "vitest";

import { computeSourceHealth } from "@/lib/health/source-health";

const HOUR = 60 * 60_000;

describe("computeSourceHealth — manual sources", () => {
  it("flags a scheduled source whose nextRefreshAt is long past as overdue", () => {
    const health = computeSourceHealth({
      source: {
        refreshIntervalMinutes: 1440,
        nextRefreshAt: new Date(Date.now() - 48 * HOUR),
        autoRefresh: true,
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
      },
      lastRun: null,
      runningRun: null,
      p95DurationMs: null,
    });
    // A manual source that hasn't run yet is "never-run", not "overdue".
    expect(health.kind).toBe("never-run");
  });
});
