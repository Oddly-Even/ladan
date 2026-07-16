/**
 * Morgonbriefen mode resolution — the deterministic life-phase rules.
 * Acceptance criteria under test:
 *   - empty instance → 01 (empty)
 *   - wizard dropout without åtkomst → 02 (building), chain broken at deliveries
 *   - åtkomst created while indexing still runs → 02 with receipt headline
 *   - chain complete but tracking off → 03 (untracked)
 *   - full drift → 04, calm iff nothing broken/weak/open
 *   - RBAC-hidden (null) facets count as calm — never "act on what you can't see"
 */
import { describe, expect, it } from "vitest";
import { isCalmDay, resolveBriefMode } from "@/lib/brief/mode";
import { chain, completeChain, facts, services } from "./helpers/brief-fixtures";

describe("resolveBriefMode", () => {
  it("empty instance → empty (01)", () => {
    expect(resolveBriefMode(facts())).toEqual({ kind: "empty" });
  });

  it("sources but no space yet → building (02)", () => {
    const f = facts({
      chain: chain({ sources: { count: 1, attention: 0, running: 1 }, firstBroken: "spaces" }),
    });
    expect(resolveBriefMode(f)).toEqual({ kind: "building", receipt: false });
  });

  it("wizard dropout — source + space but no åtkomst → building (02)", () => {
    const f = facts({
      chain: chain({
        sources: { count: 1, attention: 0, running: 0 },
        spaces: { count: 1, indexing: 0 },
        firstBroken: "deliveries",
      }),
    });
    expect(resolveBriefMode(f)).toEqual({ kind: "building", receipt: false });
  });

  it("åtkomst created while indexing still runs → building with receipt", () => {
    const f = facts({
      chain: completeChain(),
      indexing: {
        active: true,
        pagesDone: 137,
        pagesTotal: 210,
        sourceTitle: "E-tjänster",
        sourceHref: null,
      },
    });
    expect(resolveBriefMode(f)).toEqual({ kind: "building", receipt: true });
  });

  it("chain complete, indexing done, tracking off → untracked (03)", () => {
    const f = facts({ chain: completeChain(), trackingEnabled: false });
    expect(resolveBriefMode(f)).toEqual({ kind: "untracked" });
  });

  it("tracking on with nothing broken → operating, calm", () => {
    const f = facts({ chain: completeChain(), trackingEnabled: true });
    expect(resolveBriefMode(f)).toEqual({ kind: "operating", calm: true });
  });

  it("a failed job breaks the calm", () => {
    const f = facts({
      chain: completeChain(),
      trackingEnabled: true,
      queues: { failed: 1, delayed: 0, retryQueues: ["crawl"], affected: [] },
    });
    expect(resolveBriefMode(f)).toEqual({ kind: "operating", calm: false });
  });

  it("a weak query breaks the calm", () => {
    const f = facts({
      chain: completeChain(),
      trackingEnabled: true,
      queries: {
        windowDays: 2,
        total: 41,
        weak: [{ id: "q1", text: "sommarlov", kinds: ["zero_hit"] }],
        top: [],
      },
    });
    expect(resolveBriefMode(f)).toEqual({ kind: "operating", calm: false });
  });
});

describe("isCalmDay", () => {
  it("RBAC-hidden facets (null) count as calm", () => {
    const f = facts({
      chain: completeChain(),
      trackingEnabled: true,
      queues: null,
      providerFaults: null,
      caps: null,
      queries: null,
      gaps: null,
    });
    expect(isCalmDay(f)).toBe(true);
  });

  it("a service in attention breaks the calm — drafts and builds do not", () => {
    const base = { chain: completeChain(), trackingEnabled: true };
    expect(isCalmDay(facts({ ...base, services: services({ attention: 1, ready: 3 }) }))).toBe(
      false,
    );
    expect(
      isCalmDay(facts({ ...base, services: services({ draft: 1, building: 2, ready: 1 }) })),
    ).toBe(true);
    expect(resolveBriefMode(facts({ ...base, services: services({ attention: 1 }) }))).toEqual({
      kind: "operating",
      calm: false,
    });
  });

  it("delayed jobs, open gaps, cap breaches and source failures each break calm", () => {
    const base = { chain: completeChain(), trackingEnabled: true };
    expect(
      isCalmDay(
        facts({ ...base, queues: { failed: 0, delayed: 3, retryQueues: [], affected: [] } }),
      ),
    ).toBe(false);
    expect(
      isCalmDay(
        facts({
          ...base,
          gaps: [{ id: "g", theme: "bygglov", suggestedAction: null, queryCount: 4 }],
        }),
      ),
    ).toBe(false);
    expect(isCalmDay(facts({ ...base, caps: { exceeded: 1, warning: 0 } }))).toBe(false);
    expect(isCalmDay(facts({ ...base, sourceFailures: 1 }))).toBe(false);
    expect(isCalmDay(facts({ ...base, providerFaults: 2 }))).toBe(false);
  });
});
