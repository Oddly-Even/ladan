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

  it("renders a paged envelope's items as a table, not an 'N items' count", () => {
    const text = renderResultText({
      items: [{ kind: "email", value: "info@skynet.se" }],
      total: 1,
      limit: 200,
      offset: 0,
    });
    expect(text).toContain("info@skynet.se");
    expect(text).not.toContain("items: 1 items");
    // Full single page (offset 0, all rows) → no pagination footer.
    expect(text).not.toContain("Showing");
  });

  it("appends a 1-based range footer when the page is a subset", () => {
    const items = Array.from({ length: 200 }, (_, i) => ({ value: `addr-${i}@x.se` }));
    const text = renderResultText({ items, total: 552, limit: 200, offset: 200 });
    expect(text).toContain("Showing 201–400 of 552");
    const firstPage = renderResultText({
      items: [{ value: "a@x.se" }, { value: "b@x.se" }],
      total: 552,
      limit: 200,
      offset: 0,
    });
    expect(firstPage).toContain("Showing 1–2 of 552");
  });

  it("flags an empty page past the end without reading as an empty register", () => {
    expect(renderResultText({ items: [], total: 552, limit: 200, offset: 600 })).toBe(
      "No results.\n\nShowing 0 of 552 (offset 600).",
    );
    expect(renderResultText({ items: [], total: 0, limit: 200, offset: 0 })).toBe("No results.");
  });

  it("does not take the paged path when the envelope carries extra metadata", () => {
    const text = renderResultText({
      items: [{ value: "a@x.se" }],
      total: 1,
      limit: 200,
      offset: 0,
      facets: { domains: 1 },
    });
    expect(text).toContain("facets");
  });
});
