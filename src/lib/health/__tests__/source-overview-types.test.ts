import { describe, expect, it } from "vitest";

import {
  compareHealthEntries,
  countByHealth,
  isAttentionStatus,
  type SourceHealthEntry,
} from "../source-overview-types";

function entry(over: Partial<SourceHealthEntry>): SourceHealthEntry {
  return {
    id: "x",
    kind: "web",
    title: "t",
    href: null,
    collectionName: "c",
    collectionSlug: "c",
    status: "indexed",
    attention: false,
    reason: "",
    lastSuccessAt: null,
    nextRun: { kind: "manual" },
    ...over,
  };
}

describe("isAttentionStatus", () => {
  it("flags failed and overdue, nothing else", () => {
    expect(isAttentionStatus("failed")).toBe(true);
    expect(isAttentionStatus("overdue")).toBe(true);
    for (const s of ["indexed", "running", "queued", "draft"] as const) {
      expect(isAttentionStatus(s)).toBe(false);
    }
  });
});

describe("countByHealth", () => {
  it("rolls per-source statuses into the hero tiles", () => {
    const counts = countByHealth([
      entry({ status: "indexed" }),
      entry({ status: "indexed" }),
      entry({ status: "overdue" }),
      entry({ status: "failed" }),
      entry({ status: "running" }),
      entry({ status: "queued" }), // queued counts toward "running"
      entry({ status: "draft" }), // draft only counts toward "all"
    ]);
    expect(counts).toEqual({ all: 7, fresh: 2, overdue: 1, failed: 1, running: 2 });
  });

  it("is empty for no sources", () => {
    expect(countByHealth([])).toEqual({ all: 0, fresh: 0, overdue: 0, failed: 0, running: 0 });
  });
});

describe("compareHealthEntries", () => {
  it("orders attention-first (failed → overdue → … → indexed)", () => {
    const sorted = [
      entry({ id: "indexed", status: "indexed" }),
      entry({ id: "failed", status: "failed" }),
      entry({ id: "overdue", status: "overdue" }),
      entry({ id: "running", status: "running" }),
    ].sort(compareHealthEntries);
    expect(sorted.map((e) => e.id)).toEqual(["failed", "overdue", "running", "indexed"]);
  });

  it("breaks ties by most-recent success", () => {
    const older = entry({ id: "older", status: "indexed", lastSuccessAt: "2026-06-01T00:00:00Z" });
    const newer = entry({ id: "newer", status: "indexed", lastSuccessAt: "2026-06-10T00:00:00Z" });
    expect([older, newer].sort(compareHealthEntries).map((e) => e.id)).toEqual(["newer", "older"]);
  });
});
