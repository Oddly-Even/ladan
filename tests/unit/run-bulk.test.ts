/**
 * `runBulk` — the generic bulk fan-out behind the operator UI's bulk-action
 * bars. Verifies it collects partial failures instead of throwing, bounds
 * concurrency, dedupes ids, and surfaces a fully-denied caller as all-failed.
 */
import { describe, expect, it } from "vitest";

import { runBulk } from "@/lib/commands/bulk";
import { AuthzError } from "@/lib/auth/authz-context";

describe("runBulk", () => {
  it("reports every id as succeeded when perItem resolves", async () => {
    const ids = ["a", "b", "c"];
    const result = await runBulk(ids, async () => {});
    expect(result.succeeded.sort()).toEqual(["a", "b", "c"]);
    expect(result.failed).toEqual([]);
  });

  it("collects per-item failures without throwing and keeps the rest", async () => {
    const ids = ["1", "2", "3", "4"];
    const result = await runBulk(ids, async (id) => {
      if (Number(id) % 2 === 0) throw new Error("boom");
    });
    expect(result.succeeded.sort()).toEqual(["1", "3"]);
    expect(result.failed.map((f) => f.id).sort()).toEqual(["2", "4"]);
    expect(result.failed.every((f) => f.error === "boom")).toBe(true);
    expect(result.succeeded.length + result.failed.length).toBe(ids.length);
  });

  it("never exceeds the concurrency bound", async () => {
    let inFlight = 0;
    let peak = 0;
    const ids = Array.from({ length: 20 }, (_, i) => String(i));
    await runBulk(
      ids,
      async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 1));
        inFlight -= 1;
      },
      { concurrency: 3 },
    );
    expect(peak).toBeLessThanOrEqual(3);
  });

  it("dedupes ids so each runs exactly once", async () => {
    const seen: string[] = [];
    const result = await runBulk(["x", "x", "y", "x"], async (id) => {
      seen.push(id);
    });
    expect(seen.sort()).toEqual(["x", "y"]);
    expect(result.succeeded.sort()).toEqual(["x", "y"]);
  });

  it("lands a thrown AuthzError in failed without throwing (total denial surfaces)", async () => {
    const ids = ["a", "b"];
    const result = await runBulk(ids, async () => {
      throw new AuthzError("update", "Source");
    });
    expect(result.succeeded).toEqual([]);
    expect(result.failed.map((f) => f.id).sort()).toEqual(["a", "b"]);
  });
});
