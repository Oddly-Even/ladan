/**
 * morning_brief cache — pending→ready round-trip, signature-mismatch reset,
 * the stale-job guard in `runBriefEnrichJob`, and pruning.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  markBriefPending,
  pruneBriefCache,
  readBriefCache,
  writeBriefResult,
} from "@/lib/brief/cache";
import { runBriefEnrichJob } from "@/lib/brief/generate";
import type { BriefFactsSnapshot } from "@/lib/brief/signature";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  // completion_model included so the no-helper-model path is deterministic
  // regardless of what earlier files in this worker's DB seeded.
  await db.execute(sql`TRUNCATE morning_brief, completion_model CASCADE`);
});

const snapshot: BriefFactsSnapshot = {
  day: "2026-07-13",
  spaceSlug: "sundsvall",
  spaceName: "Information om Sundsvall",
  queuesFailed: 0,
  queuesDelayed: 0,
  affected: [],
  providerFaults: 0,
  capsExceeded: 0,
  queryWindowDays: 1,
  queryTotal: 12,
  weakQueries: [],
  gaps: [],
  serviceCounts: { draft: 0, building: 0, updating: 0, ready: 0, attention: 0 },
};

describe("morning_brief cache", () => {
  it("pending → ready round-trip preserves the enrichment JSON", async () => {
    await markBriefPending("2026-07-13", "sv", "sig-a");
    let row = await readBriefCache("2026-07-13", "sv");
    expect(row).toMatchObject({ status: "pending", factsSignature: "sig-a", enrichment: null });

    const enrichment = {
      headline: [
        { kind: "text" as const, text: "Kunskapen svarade på " },
        { kind: "link" as const, text: "12", href: "/insights/queries" },
      ],
      p1Lead: "En lugn helg.",
    };
    await writeBriefResult("2026-07-13", "sv", "sig-a", enrichment);
    row = await readBriefCache("2026-07-13", "sv");
    expect(row).toMatchObject({ status: "ready", generatedAt: expect.any(Date) });
    expect(row!.enrichment).toEqual(enrichment);
  });

  it("re-claiming with a new signature resets ready → pending", async () => {
    await writeBriefResult("2026-07-13", "sv", "sig-a", {
      headline: [{ kind: "text", text: "x" }],
    });
    await markBriefPending("2026-07-13", "sv", "sig-b");
    const row = await readBriefCache("2026-07-13", "sv");
    expect(row).toMatchObject({ status: "pending", factsSignature: "sig-b", enrichment: null });
  });

  it("locales cache independently", async () => {
    await markBriefPending("2026-07-13", "sv", "sig-a");
    await markBriefPending("2026-07-13", "en", "sig-b");
    expect((await readBriefCache("2026-07-13", "sv"))!.factsSignature).toBe("sig-a");
    expect((await readBriefCache("2026-07-13", "en"))!.factsSignature).toBe("sig-b");
  });

  it("runBriefEnrichJob skips stale jobs (signature moved on)", async () => {
    await markBriefPending("2026-07-13", "sv", "sig-new");
    const result = await runBriefEnrichJob({
      day: "2026-07-13",
      locale: "sv",
      signature: "sig-old",
      snapshot,
    });
    expect(result).toEqual({ status: "stale" });
    expect((await readBriefCache("2026-07-13", "sv"))!.status).toBe("pending");
  });

  it("runBriefEnrichJob without a helper model writes failed — template stands", async () => {
    await markBriefPending("2026-07-13", "sv", "sig-a");
    const result = await runBriefEnrichJob({
      day: "2026-07-13",
      locale: "sv",
      signature: "sig-a",
      snapshot,
    });
    expect(result).toEqual({ status: "failed" });
    expect((await readBriefCache("2026-07-13", "sv"))!.status).toBe("failed");
  });

  it("prunes rows older than the keep window", async () => {
    await markBriefPending("2026-07-01", "sv", "sig-old");
    await markBriefPending("2026-07-13", "sv", "sig-new");
    const pruned = await pruneBriefCache(7, new Date("2026-07-13T12:00:00Z"));
    expect(pruned).toBe(1);
    expect(await readBriefCache("2026-07-01", "sv")).toBeNull();
    expect(await readBriefCache("2026-07-13", "sv")).not.toBeNull();
  });
});
