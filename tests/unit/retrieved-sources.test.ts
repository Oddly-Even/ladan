import { describe, expect, it } from "vitest";
import { toRetrievedSources } from "@/lib/analytics/query-signal";

function hit(i: number) {
  return {
    source_url: `https://example.com/${i}`,
    title: `Page ${i}`,
    score: 1 - i / 100,
    chunkId: `chunk-${i}`,
    sourceDocumentId: `doc-${i}`,
  };
}

describe("toRetrievedSources", () => {
  it("returns null for an empty hit list", () => {
    expect(toRetrievedSources([])).toBeNull();
  });

  it("projects hit fields into the stored record", () => {
    expect(toRetrievedSources([hit(1)])).toEqual([
      {
        sourceDocumentId: "doc-1",
        chunkId: "chunk-1",
        score: 0.99,
        sourceUrl: "https://example.com/1",
        title: "Page 1",
      },
    ]);
  });

  it("defaults missing ids and score to null", () => {
    expect(toRetrievedSources([{ source_url: "https://example.com/x", title: null }])).toEqual([
      {
        sourceDocumentId: null,
        chunkId: null,
        score: null,
        sourceUrl: "https://example.com/x",
        title: null,
      },
    ]);
  });

  it("caps the record at 20 sources", () => {
    const hits = Array.from({ length: 30 }, (_, i) => hit(i));
    const result = toRetrievedSources(hits);
    expect(result).toHaveLength(20);
    expect(result?.[0]?.sourceUrl).toBe("https://example.com/0");
    expect(result?.[19]?.sourceUrl).toBe("https://example.com/19");
  });
});
