/**
 * Unit coverage for the deterministic eval metrics. Pure functions — no DB.
 * Builds minimal `SearchHit`-shaped objects (only the fields the metrics read)
 * and asserts P@k / MRR / nDCG plus the grain-aware match-id resolution.
 */
import { describe, expect, it } from "vitest";
import {
  citationMetrics,
  hitMatchId,
  ndcgAtK,
  normalizeUrl,
  precisionAtK,
  reciprocalRank,
  scoreArm,
} from "@/lib/eval/metrics";
import type { EvalCitation, ExpectedSource, SearchHit } from "@/lib/eval/types";

/** A hit carrying just the identity fields the metrics use. */
function hit(opts: {
  chunkId: string;
  sourceId: string;
  sourceDocumentId: string | null;
  score?: number;
}): SearchHit {
  return {
    text: "",
    source_url: "https://example.test/x",
    title: null,
    score: opts.score ?? 0,
    sourceType: "crawl-page",
    sourceId: opts.sourceId,
    chunkId: opts.chunkId,
    sourceDocumentId: opts.sourceDocumentId,
    mimeType: "text/html",
    crawledAt: null,
    publishedAt: null,
    modifiedAt: null,
    effectiveDate: null,
    authorityTier: "general_web",
    collectionSlug: null,
  };
}

describe("hitMatchId", () => {
  it("resolves document grain to sourceDocumentId, falling back to sourceId", () => {
    expect(
      hitMatchId(hit({ chunkId: "c", sourceId: "s", sourceDocumentId: "d" }), "document"),
    ).toBe("d");
    expect(
      hitMatchId(hit({ chunkId: "c", sourceId: "s", sourceDocumentId: null }), "document"),
    ).toBe("s");
  });

  it("resolves chunk grain to chunkId", () => {
    expect(hitMatchId(hit({ chunkId: "c", sourceId: "s", sourceDocumentId: "d" }), "chunk")).toBe(
      "c",
    );
  });
});

describe("precisionAtK", () => {
  it("computes running precision over the top k, padding past the result list", () => {
    // ranked: [rel, miss, rel], expected {a,c}
    const ranked = ["a", "b", "c"];
    const expected = new Set(["a", "c"]);
    expect(precisionAtK(ranked, expected, 3)).toEqual([1, 1 / 2, 2 / 3]);
    // k beyond the list: positions 4,5 are non-relevant → precision dilutes
    expect(precisionAtK(ranked, expected, 5)).toEqual([1, 1 / 2, 2 / 3, 2 / 4, 2 / 5]);
  });

  it("is all-zero when nothing matches", () => {
    expect(precisionAtK(["x", "y"], new Set(["z"]), 2)).toEqual([0, 0]);
  });
});

describe("reciprocalRank", () => {
  it("is 1/rank of the first relevant hit", () => {
    expect(reciprocalRank(["a", "b", "c"], new Set(["c"]))).toBe(1 / 3);
    expect(reciprocalRank(["a", "b"], new Set(["a"]))).toBe(1);
  });
  it("is 0 when no hit matches", () => {
    expect(reciprocalRank(["a", "b"], new Set(["z"]))).toBe(0);
  });
});

describe("ndcgAtK", () => {
  it("is 1 when the only relevant doc is ranked first", () => {
    expect(ndcgAtK(["a", "b", "c"], new Set(["a"]), 3)).toBeCloseTo(1, 10);
  });

  it("is below 1 when the relevant doc is ranked lower", () => {
    // single relevant at rank 2: DCG = 1/log2(3), IDCG = 1/log2(2) = 1
    expect(ndcgAtK(["a", "b"], new Set(["b"]), 2)).toBeCloseTo(1 / Math.log2(3), 10);
  });

  it("is 0 when there are no expected ids", () => {
    expect(ndcgAtK(["a", "b"], new Set<string>(), 2)).toBe(0);
  });
});

describe("scoreArm", () => {
  it("resolves match ids by grain and derives the parallel metric arrays", () => {
    const hits = [
      hit({ chunkId: "c1", sourceId: "s1", sourceDocumentId: "d1", score: 0.9 }),
      hit({ chunkId: "c2", sourceId: "s2", sourceDocumentId: "d2", score: 0.5 }),
    ];
    const doc = scoreArm(hits, ["d2"], 2, "document");
    expect(doc.hitIds).toEqual(["d1", "d2"]);
    expect(doc.hitScores).toEqual([0.9, 0.5]);
    expect(doc.precisionAtK).toEqual([0, 1 / 2]);
    expect(doc.mrr).toBe(1 / 2);

    // Same hits scored at chunk grain against a chunk id.
    const chunk = scoreArm(hits, ["c1"], 2, "chunk");
    expect(chunk.hitIds).toEqual(["c1", "c2"]);
    expect(chunk.mrr).toBe(1);
    expect(chunk.precisionAtK).toEqual([1, 1 / 2]);
  });
});

describe("normalizeUrl", () => {
  it("lowercases host, drops scheme + trailing slash, keeps the query", () => {
    expect(normalizeUrl("https://Example.test/Path/")).toBe("example.test/Path");
    expect(normalizeUrl("http://example.test/a?id=2#frag")).toBe("example.test/a?id=2");
    expect(normalizeUrl("https://example.test/")).toBe("example.test");
  });
});

describe("citationMetrics", () => {
  const cite = (n: number, url: string): EvalCitation => ({ n, title: null, url, score: 0 });
  const exp = (url: string): ExpectedSource => ({ id: url, label: url, url });

  it("scores precision/recall of cited URLs against expected URLs (normalized)", () => {
    // cited {a,b}; expected {a,c} → overlap {a}: precision 1/2, recall 1/2.
    const cites = [cite(1, "https://x.test/a/"), cite(2, "https://x.test/b")];
    const expected = [exp("http://x.test/a"), exp("https://x.test/c")];
    expect(citationMetrics(cites, expected)).toEqual({ precision: 1 / 2, recall: 1 / 2 });
  });

  it("is perfect when the cited set equals the expected set", () => {
    const cites = [cite(1, "https://x.test/a")];
    expect(citationMetrics(cites, [exp("https://x.test/a")])).toEqual({ precision: 1, recall: 1 });
  });

  it("is 0 precision with no citations and 0 recall with no expected URLs", () => {
    expect(citationMetrics([], [exp("https://x.test/a")])).toEqual({ precision: 0, recall: 0 });
    expect(citationMetrics([cite(1, "https://x.test/a")], [])).toEqual({ precision: 0, recall: 0 });
  });

  it("ignores expected sources that carry no URL (id-only retrieval truth)", () => {
    const cites = [cite(1, "https://x.test/a")];
    const expected: ExpectedSource[] = [{ id: "doc-1", label: "doc" }];
    // No expected URLs → recall 0; the citation grounds nothing.
    expect(citationMetrics(cites, expected)).toEqual({ precision: 0, recall: 0 });
  });
});
