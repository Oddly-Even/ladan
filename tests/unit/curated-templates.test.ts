/**
 * Curated-template scaffold helpers: the picker projection, the seeded markdown
 * skeleton, and the suggested concept id. Pure — no DB, no model.
 */
import { describe, expect, it } from "vitest";

import { isValidConceptId } from "@/lib/curated/concept-id";
import { CURATED_TEMPLATE_DEFAULTS } from "@/lib/curated-templates/catalog";
import {
  getCuratedTemplate,
  listCuratedTemplates,
  renderSkeleton,
  suggestConceptId,
} from "@/lib/curated-templates/scaffold";

describe("listCuratedTemplates", () => {
  it("projects every template in the requested locale", () => {
    const sv = listCuratedTemplates("sv");
    expect(sv).toHaveLength(CURATED_TEMPLATE_DEFAULTS.length);
    const incident = sv.find((t) => t.id === "incident");
    expect(incident?.title).toBe("Incidentrapport");
    expect(incident?.sectionHeadings).toContain("Grundorsak");

    const en = listCuratedTemplates("en");
    expect(en.find((t) => t.id === "incident")?.title).toBe("Incident report");
  });
});

describe("renderSkeleton", () => {
  it("renders every section as a heading plus a guidance prompt", () => {
    const incident = getCuratedTemplate("incident")!;
    const body = renderSkeleton(incident, "en");
    for (const section of incident.sections) {
      expect(body).toContain(`## ${section.heading.en}`);
      expect(body).toContain(`> ${section.guidance.en}`);
    }
  });

  it("uses the requested locale", () => {
    const incident = getCuratedTemplate("incident")!;
    expect(renderSkeleton(incident, "sv")).toContain("## Sammanfattning");
  });
});

describe("suggestConceptId", () => {
  it("builds a valid <prefix>/<slug> concept id", () => {
    const incident = getCuratedTemplate("incident")!;
    const id = suggestConceptId(incident, "Driftstörning i e-tjänsten");
    expect(id.startsWith("incidents/")).toBe(true);
    expect(isValidConceptId(id)).toBe(true);
  });

  it("falls back to the template id when the title slugifies to empty", () => {
    const incident = getCuratedTemplate("incident")!;
    const id = suggestConceptId(incident, "！！！");
    expect(id).toBe("incidents/incident");
    expect(isValidConceptId(id)).toBe(true);
  });
});

describe("catalog integrity", () => {
  it("every template prefix + title yields a valid concept id and has a required section", () => {
    for (const template of CURATED_TEMPLATE_DEFAULTS) {
      expect(isValidConceptId(suggestConceptId(template, "Test"))).toBe(true);
      expect(template.sections.some((s) => s.required)).toBe(true);
    }
  });
});
