import { describe, expect, it } from "vitest";
import { humanizeTimestamp, isIsoTimestamp, renderResultText } from "@/lib/mcp/render-text";

describe("isIsoTimestamp / humanizeTimestamp", () => {
  it("recognizes ISO timestamps and humanizes them to minute precision", () => {
    expect(isIsoTimestamp("2026-06-12T08:16:47.696Z")).toBe(true);
    expect(isIsoTimestamp("2026-06-12T08:16:47Z")).toBe(true);
    expect(isIsoTimestamp("2026-06-12T08:16:47+02:00")).toBe(true);
    expect(isIsoTimestamp("2026-06-12")).toBe(false);
    expect(isIsoTimestamp("not a date")).toBe(false);
    expect(humanizeTimestamp("2026-06-12T08:16:47.696Z")).toBe("2026-06-12 08:16");
  });
});

describe("renderResultText", () => {
  it("renders scalars and null results plainly", () => {
    expect(renderResultText(null)).toBe("Done.");
    expect(renderResultText(undefined)).toBe("Done.");
    expect(renderResultText("ok")).toBe("ok");
    expect(renderResultText(42)).toBe("42");
    expect(renderResultText(true)).toBe("true");
  });

  it("renders an empty array as a no-results line", () => {
    expect(renderResultText([])).toBe("No results.");
  });

  it("renders a record list as a markdown table, informative columns first, ids last", () => {
    const rows = [
      {
        id: "182834d2-bb7a-4a0b-87d5-aea5f371014c",
        collectionId: "95c74de5-672f-4c70-8e2e-19c7665cf21b",
        kind: "dataset",
        name: "Kolada – Nyckeltal",
        paused: false,
        nextRefreshAt: "2026-06-13T08:40:57.048Z",
      },
    ];
    const text = renderResultText(rows);
    expect(text).toContain("1 result:");
    const header = text.split("\n")[2]!;
    // name + kind (preferred) lead; id-ish columns trail.
    expect(header.indexOf("name")).toBeLessThan(header.indexOf("kind"));
    expect(header.indexOf("kind")).toBeLessThan(header.indexOf("id"));
    expect(header.indexOf("paused")).toBeLessThan(header.indexOf("id"));
    // Timestamp humanized in the cell.
    expect(text).toContain("2026-06-13 08:40");
    expect(text).not.toContain("08:40:57.048Z");
  });

  it("caps rows and points at the structured result for the rest", () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ name: `row ${i}` }));
    const text = renderResultText(rows);
    expect(text).toContain("60 results:");
    expect(text).toContain("row 49");
    expect(text).not.toContain("row 50");
    expect(text).toContain("… and 10 more (full data in the structured result).");
  });

  it("caps columns but keeps an id column reachable", () => {
    const row: Record<string, unknown> = { id: "abc-123" };
    for (let i = 0; i < 12; i++) row[`field_${i}`] = i;
    const text = renderResultText([row]);
    expect(text).toContain("id");
    expect(text).toContain("abc-123");
  });

  it("renders composite cells as counts, not JSON", () => {
    const text = renderResultText([
      { name: "a", tags: ["x", "y"], config: { deep: { nested: 1 } } },
    ]);
    expect(text).toContain("x, y");
    expect(text).toContain("{1 fields}");
    expect(text).not.toContain("nested");
  });

  it("renders a single record as key: value lines", () => {
    const text = renderResultText({
      name: "Push source",
      status: "active",
      createdAt: "2026-06-12T08:16:47.696Z",
    });
    expect(text).toBe("name: Push source\nstatus: active\ncreatedAt: 2026-06-12 08:16");
  });

  it("escapes markdown table delimiters in cells", () => {
    const text = renderResultText([{ name: "a | b", note: "line1\nline2" }]);
    expect(text).toContain("a \\| b");
    expect(text).toContain("line1 line2");
  });
});
