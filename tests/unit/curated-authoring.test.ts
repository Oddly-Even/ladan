/**
 * Curated-authoring assembly: turning a raw helper-model draft into an OKF
 * document following the template's section order, and reporting the required
 * sections the brief left empty. Pure — no DB, no model.
 */
import { describe, expect, it } from "vitest";

import { getCuratedTemplate } from "@/lib/curated-templates/scaffold";
import { assembleCuratedDoc } from "@/lib/curated-templates/assemble";
import type { CuratedDocDraft } from "@/lib/schemas/curated-authoring";

const incident = getCuratedTemplate("incident")!;

function draft(over: Partial<CuratedDocDraft> = {}): CuratedDocDraft {
  return {
    title: "Driftstörning",
    description: "E-tjänsten var nere.",
    tags: ["e-tjänst"],
    sections: [],
    ...over,
  };
}

describe("assembleCuratedDoc", () => {
  it("orders sections by the template and fills frontmatter", () => {
    const result = assembleCuratedDoc(
      incident,
      draft({
        sections: [
          { key: "summary", content: "Tjänsten var nere i en timme." },
          { key: "impact", content: "Invånare kunde inte ansöka." },
          { key: "root_cause", content: "Felaktig driftsättning." },
          { key: "resolution", content: "Rullade tillbaka." },
        ],
      }),
      "sv",
    );

    expect(result.frontmatter.type).toBe("Incident");
    expect(result.frontmatter.title).toBe("Driftstörning");
    expect(result.conceptId).toBe("incidents/driftstorning");
    // Tags merge the template's suggestion with the model's, deduped.
    expect(result.frontmatter.tags).toEqual(["incident", "e-tjänst"]);
    // Body follows template order: Summary heading precedes Root cause heading.
    expect(result.body.indexOf("## Sammanfattning")).toBeLessThan(
      result.body.indexOf("## Grundorsak"),
    );
    expect(result.body).toContain("Felaktig driftsättning.");
  });

  it("flags required sections the brief did not cover and keeps their guidance prompt", () => {
    const result = assembleCuratedDoc(
      incident,
      draft({
        sections: [
          { key: "summary", content: "Tjänsten var nere." },
          // impact, root_cause, resolution left empty
        ],
      }),
      "sv",
    );

    expect(result.missing).toEqual(["Påverkan och berörda", "Grundorsak", "Åtgärd"]);
    // The empty required section keeps its guidance blockquote.
    expect(result.body).toContain("> Vad som låg bakom händelsen, så långt det är känt.");
  });

  it("ignores section keys the model invented", () => {
    const result = assembleCuratedDoc(
      incident,
      draft({ sections: [{ key: "not_a_section", content: "ignored" }] }),
      "en",
    );
    expect(result.body).not.toContain("ignored");
    // All required sections are missing since nothing real was supplied.
    expect(result.missing.length).toBe(incident.sections.filter((s) => s.required).length);
  });

  it("falls back to the template title when the model returns a blank title", () => {
    const result = assembleCuratedDoc(incident, draft({ title: "  " }), "en");
    expect(result.frontmatter.title).toBe("Incident report");
    expect(result.conceptId).toBe("incidents/incident-report");
  });
});
