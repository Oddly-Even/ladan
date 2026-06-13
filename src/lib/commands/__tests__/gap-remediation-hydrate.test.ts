/**
 * Pure hydration of a raw gap-remediation proposal: the helper model's actions
 * are re-resolved against source-of-truth (catalog, the space's real sources,
 * registered rerank models, existing slugs) and clamped to ranges before anyone
 * applies them. These tests pin the "never trust the model's ids" guarantees
 * with no DB or LLM.
 */
import { describe, expect, it } from "vitest";
import { hydrateRemediation } from "@/lib/commands/gap-remediation";
import type { GapRemediationProposal } from "@/lib/schemas/gap-remediation";

const CTX = {
  gapSlug: "bygglov",
  gapSpaceName: "Bygglov",
  spaceSlugs: new Set(["bygglov", "skola"]),
  spaceNameBySlug: new Map([
    ["bygglov", "Bygglov"],
    ["skola", "Skola"],
  ]),
  sourceById: new Map([["11111111-1111-1111-1111-111111111111", { label: "https://x.se" }]]),
  catalogById: new Map([["boverket-pbl-kunskapsbanken", { label: "Boverket PBL" }]]),
  rerankById: new Map([["22222222-2222-2222-2222-222222222222", { modelName: "bge-reranker" }]]),
};

function proposal(actions: GapRemediationProposal["actions"]): GapRemediationProposal {
  return { actions };
}

describe("hydrateRemediation", () => {
  it("keeps a real catalog entry and drops an invented one", () => {
    const out = hydrateRemediation(
      proposal([
        {
          kind: "install_catalog_source",
          entryId: "boverket-pbl-kunskapsbanken",
          reason: "PBL",
          confidence: "high",
        },
        { kind: "install_catalog_source", entryId: "nope", reason: "invented", confidence: "low" },
      ]),
      CTX,
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.action).toMatchObject({
      kind: "install_catalog_source",
      entryId: "boverket-pbl-kunskapsbanken",
    });
    expect(out[0]!.label).toBe("Boverket PBL");
    expect(out[0]!.targetSpace).toBe("Bygglov");
  });

  it("keeps a valid targetSlug and drops a hallucinated one (falling back to the gap space)", () => {
    const out = hydrateRemediation(
      proposal([
        {
          kind: "install_catalog_source",
          entryId: "boverket-pbl-kunskapsbanken",
          targetSlug: "skola",
          reason: "x",
          confidence: "medium",
        },
        {
          kind: "install_catalog_source",
          entryId: "boverket-pbl-kunskapsbanken",
          targetSlug: "ghost",
          reason: "y",
          confidence: "medium",
        },
      ]),
      CTX,
    );
    expect(out).toHaveLength(2);
    const a0 = out[0]!.action as Extract<
      (typeof out)[0]["action"],
      { kind: "install_catalog_source" }
    >;
    const a1 = out[1]!.action as Extract<
      (typeof out)[1]["action"],
      { kind: "install_catalog_source" }
    >;
    expect(a0.targetSlug).toBe("skola");
    expect(out[0]!.targetSpace).toBe("Skola");
    expect(a1.targetSlug).toBeUndefined();
    expect(out[1]!.targetSpace).toBe("Bygglov");
  });

  it("drops tune_crawl for an unknown source and clamps the settings", () => {
    const out = hydrateRemediation(
      proposal([
        {
          kind: "tune_crawl",
          sourceId: "11111111-1111-1111-1111-111111111111",
          set: { depth: 99, refreshIntervalMinutes: 1, crawlScope: "bogus" },
          reason: "deeper",
          confidence: "medium",
        },
        {
          kind: "tune_crawl",
          sourceId: "99999999-9999-9999-9999-999999999999",
          set: { depth: 2 },
          reason: "ghost",
          confidence: "low",
        },
      ]),
      CTX,
    );
    expect(out).toHaveLength(1);
    const set = (out[0]!.action as Extract<(typeof out)[0]["action"], { kind: "tune_crawl" }>).set;
    expect(set.depth).toBe(10); // clamped to max
    expect(set.refreshIntervalMinutes).toBe(5); // clamped to min
    expect(set.crawlScope).toBeUndefined(); // invalid enum dropped
  });

  it("drops a tune_crawl whose settings all resolve to nothing", () => {
    const out = hydrateRemediation(
      proposal([
        {
          kind: "tune_crawl",
          sourceId: "11111111-1111-1111-1111-111111111111",
          set: { crawlScope: "bogus" },
          reason: "x",
          confidence: "low",
        },
      ]),
      CTX,
    );
    expect(out).toHaveLength(0);
  });

  it("keeps tune_retrieval only for a registered rerank model", () => {
    const out = hydrateRemediation(
      proposal([
        {
          kind: "tune_retrieval",
          rerankModelId: "22222222-2222-2222-2222-222222222222",
          reason: "rank",
          confidence: "high",
        },
        {
          kind: "tune_retrieval",
          rerankModelId: "deadbeef-0000-0000-0000-000000000000",
          reason: "ghost",
          confidence: "low",
        },
      ]),
      CTX,
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.label).toBe("bge-reranker");
  });

  it("sanitizes a create_space slug and drops incomplete ones", () => {
    const out = hydrateRemediation(
      proposal([
        {
          kind: "create_space",
          name: "Avfall",
          slug: "Avfall & Återvinning!",
          audienceDescription: "Svar om avfall.",
          reason: "new domain",
          confidence: "medium",
        },
        {
          kind: "create_space",
          name: "Tom",
          slug: "tom",
          reason: "missing desc",
          confidence: "low",
        },
      ]),
      CTX,
    );
    expect(out).toHaveLength(1);
    const action = out[0]!.action as Extract<(typeof out)[0]["action"], { kind: "create_space" }>;
    expect(action.slug).toBe("avfall-atervinning");
    expect(action.exampleQuestions).toEqual([]);
  });
});
