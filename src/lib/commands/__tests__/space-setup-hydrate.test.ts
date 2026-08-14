/**
 * Pure hydration of a raw space-setup proposal: the helper model's output is
 * re-resolved against source-of-truth before anyone sees it. These tests pin
 * the "never trust the model's ids" guarantees with no DB or LLM.
 */
import { describe, expect, it } from "vitest";
import { hydrateSpaceSetupProposal } from "@/lib/commands/space-setup";
import { SOURCE_CATALOG } from "@/lib/source-catalog";
import type { SpaceSetupProposal } from "@/lib/schemas/space-setup";

const SPACES = [
  { slug: "bygglov", name: "Bygglov" },
  { slug: "skola", name: "Skola" },
];

function raw(overrides: Partial<SpaceSetupProposal> = {}): SpaceSetupProposal {
  return {
    existingMatches: [],
    newSpace: {
      name: "Bygglov Sundsvall",
      slug: "bygglov-sundsvall",
      audienceDescription: "Svar om bygglov.",
      exampleQuestions: ["Hur söker jag bygglov?"],
    },
    catalogEntries: [],
    datasets: [],
    municipalityName: null,
    ...overrides,
  };
}

describe("hydrateSpaceSetupProposal", () => {
  it("keeps existing matches that resolve and drops ones that don't", () => {
    const result = hydrateSpaceSetupProposal(
      raw({
        existingMatches: [
          { slug: "bygglov", relevance: "strong", reason: "covers permits" },
          { slug: "ghost-space", relevance: "partial", reason: "hallucinated" },
        ],
      }),
      SPACES,
      SOURCE_CATALOG,
    );
    expect(result.existingMatches).toEqual([
      { slug: "bygglov", name: "Bygglov", relevance: "strong", reason: "covers permits" },
    ]);
  });

  it("classifies feed/crawl entries and drops unknown or mis-bucketed ids", () => {
    const result = hydrateSpaceSetupProposal(
      raw({
        catalogEntries: [
          { entryId: "boverket-pbl-kunskapsbanken", reason: "PBL" }, // real crawl
          { entryId: "kolada-kpi", reason: "wrong bucket" }, // dataset, not feed/crawl
          { entryId: "nope", reason: "invented" },
        ],
      }),
      SPACES,
      SOURCE_CATALOG,
    );
    expect(result.catalogEntries.map((c) => c.entryId)).toEqual(["boverket-pbl-kunskapsbanken"]);
    expect(result.catalogEntries[0]!.kind).toBe("crawl");
  });

  it("keeps dataset entries only in the datasets bucket", () => {
    const result = hydrateSpaceSetupProposal(
      raw({
        datasets: [
          { entryId: "kolada-kpi", reason: "KPIs" }, // real dataset
          { entryId: "boverket-pbl-kunskapsbanken", reason: "not a dataset" },
        ],
      }),
      SPACES,
      SOURCE_CATALOG,
    );
    expect(result.datasets.map((d) => d.entryId)).toEqual(["kolada-kpi"]);
    expect(result.datasets[0]!.providerId).toBe("kolada");
  });

  it("resolves a named municipality to its verified e-service portal", () => {
    const result = hydrateSpaceSetupProposal(
      raw({ municipalityName: "Sundsvall" }),
      SPACES,
      SOURCE_CATALOG,
    );
    expect(result.eservice).toEqual({
      url: "https://e-tjanster.sundsvall.se",
      name: "Sundsvalls kommun",
      municipalityName: "Sundsvalls kommun",
    });
  });

  it("returns no e-service when none is named or the name is unknown", () => {
    expect(
      hydrateSpaceSetupProposal(raw({ municipalityName: null }), SPACES, SOURCE_CATALOG).eservice,
    ).toBeNull();
    expect(
      hydrateSpaceSetupProposal(raw({ municipalityName: "Atlantis" }), SPACES, SOURCE_CATALOG)
        .eservice,
    ).toBeNull();
  });

  it("sanitizes the proposed slug", () => {
    const result = hydrateSpaceSetupProposal(
      raw({
        newSpace: {
          name: "Bygglov Sundsvall",
          slug: "Bygglov Sundsvall!",
          audienceDescription: "x",
          exampleQuestions: [],
        },
      }),
      SPACES,
      SOURCE_CATALOG,
    );
    expect(result.newSpace.slug).toBe("bygglov-sundsvall");
  });
});
