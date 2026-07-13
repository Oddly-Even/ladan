/**
 * `isStuckDelayed` — the line between genuinely stuck work and intentional
 * scheduling. Every BullMQ job scheduler parks its NEXT tick in the delayed
 * set, so treating raw delayed counts as "stuck" cries wolf on a healthy
 * instance and re-running them fires daily mining/sweep jobs early.
 */
import { describe, expect, it } from "vitest";
import { isStuckDelayed } from "@/lib/queue/health";

describe("isStuckDelayed", () => {
  it("a retry-backoff job (already ran, no scheduler) is stuck", () => {
    expect(isStuckDelayed({ attemptsMade: 1 })).toBe(true);
    expect(isStuckDelayed({ attemptsMade: 2, repeatJobKey: undefined })).toBe(true);
  });

  it("a scheduler tick is never stuck, even mid-retry", () => {
    expect(isStuckDelayed({ attemptsMade: 0, repeatJobKey: "gap-mine" })).toBe(false);
    expect(isStuckDelayed({ attemptsMade: 1, repeatJobKey: "push-sweep" })).toBe(false);
  });

  it("a debounce/delay enqueue that never ran is not stuck", () => {
    expect(isStuckDelayed({ attemptsMade: 0 })).toBe(false);
    expect(isStuckDelayed({})).toBe(false);
  });
});
