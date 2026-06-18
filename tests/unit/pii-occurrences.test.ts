import { describe, expect, it } from "vitest";
import { buildSnippet, findFirstOccurrence, nearestSectionLabel } from "@/lib/pii/occurrences";

describe("findFirstOccurrence", () => {
  it("locates an email case-insensitively and reports the literal span", () => {
    const text = "Kontakta oss på Postur@VMST.is för frågor.";
    const span = findFirstOccurrence(text, "email", "postur@vmst.is");
    expect(span).not.toBeNull();
    expect(text.slice(span!.index, span!.index + span!.length)).toBe("Postur@VMST.is");
  });

  it("returns the first occurrence when a value repeats", () => {
    const text = "a@b.se och senare a@b.se igen";
    const span = findFirstOccurrence(text, "email", "a@b.se");
    expect(span?.index).toBe(0);
  });

  it("matches a personnummer written in a different spelling than its canonical form", () => {
    // Canonical form is the separated 12-digit spelling; the text has the
    // unseparated 12-digit form, which canonicalizes to the same value.
    const text = "Sökanden 191212121212 beviljas.";
    const span = findFirstOccurrence(text, "personnummer", "19121212-1212");
    expect(span).not.toBeNull();
    expect(text.slice(span!.index, span!.index + span!.length)).toBe("191212121212");
  });

  it("returns null when the value is absent", () => {
    expect(findFirstOccurrence("nothing here", "email", "x@y.se")).toBeNull();
  });
});

describe("buildSnippet", () => {
  it("highlights the match and adds ellipses on truncated sides", () => {
    const text = `${"x".repeat(200)} a@b.se ${"y".repeat(200)}`;
    const index = text.indexOf("a@b.se");
    const snippet = buildSnippet(text, index, "a@b.se".length);
    expect(snippet.match).toBe("a@b.se");
    expect(snippet.before.startsWith("…")).toBe(true);
    expect(snippet.after.endsWith("…")).toBe(true);
  });

  it("omits ellipses at the document edges and collapses whitespace", () => {
    const text = "VMST;Island;\npostur@vmst.is;arbetsmiljö";
    const index = text.indexOf("postur@vmst.is");
    const snippet = buildSnippet(text, index, "postur@vmst.is".length);
    expect(snippet.before).not.toContain("\n");
    expect(snippet.before.startsWith("…")).toBe(false);
    expect(snippet.after.endsWith("…")).toBe(false);
  });
});

describe("nearestSectionLabel", () => {
  const doc = ["# Top", "intro", "## Island", "Vinnueftirlitið nås på x.", "## Annat"].join("\n");

  it("returns the nearest preceding heading", () => {
    const index = doc.indexOf("Vinnueftirlitið");
    expect(nearestSectionLabel(doc, index)).toBe("Island");
  });

  it("returns null when no heading precedes the position", () => {
    const flat = "no headings at all, just text with x@y.se";
    expect(nearestSectionLabel(flat, flat.indexOf("x@y.se"))).toBeNull();
  });

  it("ignores headings that start at or after the index", () => {
    const index = doc.indexOf("# Top");
    expect(nearestSectionLabel(doc, index)).toBeNull();
  });
});
