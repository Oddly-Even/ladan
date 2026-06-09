/**
 * Phase plans for the dry-run cost estimator — pure logic, no DB. Pins which
 * `usage_event.call_phase`s one tool invocation is modeled as, and how params
 * scale them; the pricing half is covered by the integration test.
 */
import { describe, expect, it } from "vitest";
import { phasePlanFor } from "@/lib/usage/estimate";

describe("phasePlanFor", () => {
  it("search_knowledge is one embed, plus rerank only when configured", () => {
    expect(phasePlanFor("search_knowledge")).toEqual([{ phase: "search-embed", calls: 1 }]);
    expect(phasePlanFor("search_knowledge", { rerank: true })).toEqual([
      { phase: "search-embed", calls: 1 },
      { phase: "rerank", calls: 1 },
    ]);
  });

  it("deep_retrieve scales embeds and grading with hops", () => {
    expect(phasePlanFor("deep_retrieve")).toEqual([
      { phase: "deep-retrieve-analyze", calls: 1 },
      { phase: "search-embed", calls: 4 },
      { phase: "deep-retrieve-grade", calls: 2 },
    ]);
    expect(phasePlanFor("deep_retrieve", { maxHops: 1 })).toEqual([
      { phase: "deep-retrieve-analyze", calls: 1 },
      { phase: "search-embed", calls: 2 },
      { phase: "deep-retrieve-grade", calls: 1 },
    ]);
  });

  it("overview maps once per source", () => {
    expect(phasePlanFor("overview", { topK: 3 })).toEqual([
      { phase: "search-embed", calls: 1 },
      { phase: "overview-map", calls: 3 },
      { phase: "overview-reduce", calls: 1 },
    ]);
  });

  it("deep_research multiplies the deep_retrieve plan by sub-questions", () => {
    expect(phasePlanFor("deep_research", { maxSubQuestions: 2, maxHops: 1 })).toEqual([
      { phase: "deep-research-plan", calls: 1 },
      { phase: "deep-retrieve-analyze", calls: 2 },
      { phase: "search-embed", calls: 4 },
      { phase: "deep-retrieve-grade", calls: 2 },
      { phase: "deep-research-synthesize", calls: 1 },
    ]);
  });

  it("clamps out-of-range params to their bounds", () => {
    expect(phasePlanFor("overview", { topK: 999 })).toContainEqual({
      phase: "overview-map",
      calls: 25,
    });
    expect(phasePlanFor("deep_retrieve", { maxHops: 0 })).toContainEqual({
      phase: "deep-retrieve-grade",
      calls: 1,
    });
  });
});
