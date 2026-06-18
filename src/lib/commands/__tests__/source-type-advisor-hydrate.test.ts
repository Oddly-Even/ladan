/**
 * Pure clamp of a raw source-type recommendation: the helper model's
 * `sourceType` strings are constrained to the four real routing literals,
 * de-duplicated, and sorted by confidence. These tests pin the "never route to
 * a type that isn't a real create flow" guarantee with no DB or LLM.
 */
import { describe, expect, it } from "vitest";
import { hydrateSourceTypeRecommendation } from "@/lib/commands/source-type-advisor";
import type { SourceTypeRecommendation } from "@/lib/schemas/source-type-advisor";

function raw(
  recommendations: SourceTypeRecommendation["recommendations"],
): SourceTypeRecommendation {
  return { recommendations };
}

describe("hydrateSourceTypeRecommendation", () => {
  it("keeps the four known types and drops an invented one", () => {
    const out = hydrateSourceTypeRecommendation(
      raw([
        { sourceType: "curated", confidence: "high", reason: "tacit know-how" },
        { sourceType: "rss", confidence: "low", reason: "invented" },
      ]),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.sourceType).toBe("curated");
  });

  it("sorts by confidence, most-confident first", () => {
    const out = hydrateSourceTypeRecommendation(
      raw([
        { sourceType: "web", confidence: "low", reason: "maybe" },
        { sourceType: "curated", confidence: "high", reason: "best fit" },
        { sourceType: "push", confidence: "medium", reason: "perhaps" },
      ]),
    );
    expect(out.map((r) => r.sourceType)).toEqual(["curated", "push", "web"]);
  });

  it("de-duplicates a repeated type, keeping the first (highest) mention", () => {
    const out = hydrateSourceTypeRecommendation(
      raw([
        { sourceType: "open-data", confidence: "high", reason: "official data" },
        { sourceType: "open-data", confidence: "low", reason: "dup" },
      ]),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.confidence).toBe("high");
  });

  it("returns an empty array when nothing is a known type", () => {
    expect(hydrateSourceTypeRecommendation(raw([]))).toEqual([]);
    expect(
      hydrateSourceTypeRecommendation(
        raw([{ sourceType: "file", confidence: "high", reason: "nope" }]),
      ),
    ).toEqual([]);
  });
});
