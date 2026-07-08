/**
 * OKF serialize/parse round-trip. Frontmatter is preserved verbatim (including
 * unknown keys, an OKF MUST), the body survives, and a file missing the required
 * `type` is rejected on parse. Semantic comparison — not byte-for-byte, since
 * YAML formatting won't survive gray-matter + JSONB canonicalization.
 */
import { describe, expect, it } from "vitest";

import { bundlePathForConceptId } from "@/lib/curated/concept-id";
import { buildRootIndex, parseOkfFile, serializeOkfDoc } from "@/lib/curated/okf";
import type { CuratedDocRow } from "@/lib/data-sources/documents";

const row = (over: Partial<CuratedDocRow> = {}): CuratedDocRow => ({
  id: "00000000-0000-0000-0000-000000000001",
  conceptId: "services/permits/building",
  title: "Building permits",
  uri: "https://kommun.se/bygglov",
  body: "Apply for a permit. See [fees](./fees.md).",
  frontmatter: {
    type: "Service",
    title: "Building permits",
    resource: "https://kommun.se/bygglov",
    tags: ["bygglov", "permit"],
    owner: "stadsbyggnad", // unknown key — must round-trip
  },
  modifiedAt: new Date("2026-01-15T10:00:00.000Z"),
  updatedAt: new Date("2026-01-15T10:00:00.000Z"),
  status: "ready",
  ...over,
});

describe("OKF serialize/parse round-trip", () => {
  it("preserves frontmatter (incl. unknown keys) and body", () => {
    const doc = row();
    const file = serializeOkfDoc(doc);
    const parsed = parseOkfFile(bundlePathForConceptId(doc.conceptId), file);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.doc.conceptId).toBe("services/permits/building");
    expect(parsed.doc.frontmatter.type).toBe("Service");
    expect(parsed.doc.frontmatter.tags).toEqual(["bygglov", "permit"]);
    expect(parsed.doc.frontmatter.owner).toBe("stadsbyggnad");
    expect(parsed.doc.body).toContain("[fees](./fees.md)");
  });

  it("fills recommended keys from columns when frontmatter omits them", () => {
    const doc = row({ frontmatter: { type: "Service" } });
    const parsed = parseOkfFile(bundlePathForConceptId(doc.conceptId), serializeOkfDoc(doc));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.doc.frontmatter.title).toBe("Building permits");
    expect(parsed.doc.frontmatter.resource).toBe("https://kommun.se/bygglov");
    expect(parsed.doc.frontmatter.timestamp).toBe("2026-01-15T10:00:00.000Z");
  });

  it("rejects a file missing the required type", () => {
    const parsed = parseOkfFile("services/x.md", "---\ntitle: No type\n---\nbody");
    expect(parsed.ok).toBe(false);
  });

  it("rejects a reserved/invalid concept path", () => {
    expect(parseOkfFile("services/index.md", "---\ntype: x\n---\nb").ok).toBe(false);
  });

  it("root index carries okf_version and lists docs", () => {
    const index = buildRootIndex([row()]);
    expect(index).toContain("okf_version");
    expect(index).toContain("/services/permits/building.md");
  });
});
