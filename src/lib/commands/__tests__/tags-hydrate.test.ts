/**
 * Pure hydration of the tagging helper-model output. These tests pin the
 * structural guarantee that keeps the tag set bounded: vocabulary candidates are
 * slugified / clamped / deduped, and per-resource assignment can ONLY return
 * keys that are in the approved vocabulary — anything the model invents is
 * dropped. No DB, no LLM.
 */
import { describe, expect, it } from "vitest";
import { hydrateResourceTags, hydrateVocabulary } from "@/lib/commands/tags";
import type { ResourceTagProposal, VocabularyProposal } from "@/lib/schemas/tag-vocabulary";

describe("hydrateVocabulary", () => {
  const ctx = {
    maxTags: 3,
    approvedKeys: new Set(["bygglov"]),
    knownTagKeys: new Set(["bygg-lov", "skola-2024"]),
  };

  it("slugifies keys, drops already-approved, and clamps to maxTags", () => {
    const raw: VocabularyProposal = {
      tags: [
        { key: "Bygglov", label: "Bygglov" }, // already approved -> dropped
        { key: "Detalj Plan!", label: "Detaljplan" }, // slugified
        { key: "", label: "Skola" },
        { key: "", label: "Vård" },
        { key: "", label: "Extra" }, // exceeds maxTags=3 -> dropped
      ],
    };
    const out = hydrateVocabulary(raw, ctx);
    expect(out.map((c) => c.key)).toEqual(["detalj-plan", "skola", "vard"]);
  });

  it("dedupes and keeps only real off-vocabulary mergeFrom keys", () => {
    const raw: VocabularyProposal = {
      tags: [
        {
          key: "bygg",
          label: "Bygg",
          facet: "topic",
          mergeFrom: ["bygg-lov", "made-up", "bygg"],
        },
        { key: "bygg", label: "Bygg duplicate" }, // duplicate key -> dropped
      ],
    };
    const out = hydrateVocabulary(raw, { ...ctx, maxTags: 10 });
    expect(out).toHaveLength(1);
    expect(out[0]?.facet).toBe("topic");
    expect(out[0]?.mergeFrom).toEqual(["bygg-lov"]); // "made-up" not known, self filtered
  });

  it("nulls an invalid facet", () => {
    const out = hydrateVocabulary(
      { tags: [{ key: "x", label: "X", facet: "nonsense" }] },
      { ...ctx, maxTags: 10 },
    );
    expect(out[0]?.facet).toBeNull();
  });
});

describe("hydrateResourceTags", () => {
  const approved = new Set(["bygglov", "skola"]);
  const labels = new Map([
    ["bygglov", "Bygglov"],
    ["skola", "Skola"],
  ]);

  it("drops keys not in the approved vocabulary and dedupes", () => {
    const raw: ResourceTagProposal = {
      tags: [
        { key: "bygglov", confidence: "high", reason: "permits" },
        { key: "invented", confidence: "high", reason: "nope" },
        { key: "bygglov", confidence: "low", reason: "dup" },
        { key: "skola", confidence: "medium", reason: "school" },
      ],
    };
    const out = hydrateResourceTags(raw, approved, labels);
    expect(out.map((t) => t.key)).toEqual(["bygglov", "skola"]);
    expect(out[0]?.label).toBe("Bygglov");
  });
});
