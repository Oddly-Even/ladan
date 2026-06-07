/**
 * Deterministic positional retrieval metrics — pure functions, no I/O. This is
 * the unit-test surface of the eval harness: given a ranked list of hits and an
 * author's expected source ids, compute P@k / MRR / nDCG with no LLM involved.
 *
 * All metrics treat relevance as binary (a hit's resolved match id is either in
 * the expected set or not). `hitMatchId` collapses a hit to the id we score on,
 * honoring the eval set's `matchGrain`.
 */
import type {
  CitationScore,
  EvalCitation,
  ExpectedSource,
  MatchGrain,
  ScoredArm,
  SearchHit,
} from "./types";

/**
 * The id a hit is matched on. `chunk` grain scores exact passages (`chunkId`);
 * `document` grain scores at document identity (`sourceDocumentId` when present
 * — crawl hits — else `sourceId`, the owning entity for uploaded files).
 */
export function hitMatchId(hit: SearchHit, grain: MatchGrain): string {
  if (grain === "chunk") return hit.chunkId;
  return hit.sourceDocumentId ?? hit.sourceId;
}

/**
 * Precision@i for i in 1..k: (relevant in first i) / i. The array is always
 * length k; positions past the end of `ranked` count as non-relevant, so a
 * short result list drives later P@i down (it didn't retrieve enough).
 */
export function precisionAtK(ranked: string[], expected: Set<string>, k: number): number[] {
  const out: number[] = [];
  let relevant = 0;
  for (let i = 0; i < k; i++) {
    if (i < ranked.length && expected.has(ranked[i]!)) relevant++;
    out.push(relevant / (i + 1));
  }
  return out;
}

/** Reciprocal rank of the first relevant hit (1/rank), or 0 if none match. */
export function reciprocalRank(ranked: string[], expected: Set<string>): number {
  for (let i = 0; i < ranked.length; i++) {
    if (expected.has(ranked[i]!)) return 1 / (i + 1);
  }
  return 0;
}

/**
 * Normalized DCG@k with binary gains. DCG sums 1/log2(rank+1) over relevant
 * hits in the top k; IDCG is the same sum over the best achievable ordering
 * (min(|expected|, k) relevant hits up front). Returns 0 when there are no
 * expected ids (nothing to rank toward).
 */
export function ndcgAtK(ranked: string[], expected: Set<string>, k: number): number {
  const idealRelevant = Math.min(expected.size, k);
  if (idealRelevant === 0) return 0;

  let dcg = 0;
  for (let i = 0; i < Math.min(k, ranked.length); i++) {
    if (expected.has(ranked[i]!)) dcg += 1 / Math.log2(i + 2);
  }
  let idcg = 0;
  for (let i = 0; i < idealRelevant; i++) {
    idcg += 1 / Math.log2(i + 2);
  }
  return dcg / idcg;
}

/**
 * Score one retrieval arm against a question's expected ids. Resolves each hit
 * to its match id (in rank order), then derives the parallel metric arrays. `k`
 * is the arm's `topK` — the ranking depth the metrics are reported at.
 */
export function scoreArm(
  hits: SearchHit[],
  expectedSourceIds: string[],
  k: number,
  grain: MatchGrain,
): ScoredArm {
  const hitIds = hits.map((h) => hitMatchId(h, grain));
  const hitScores = hits.map((h) => h.score);
  const expected = new Set(expectedSourceIds);
  return {
    hitIds,
    hitScores,
    precisionAtK: precisionAtK(hitIds, expected, k),
    mrr: reciprocalRank(hitIds, expected),
    ndcg: ndcgAtK(hitIds, expected, k),
  };
}

/**
 * Normalize a URL for citation grounding: lowercase host, drop the scheme and a
 * single trailing slash, ignore the fragment. Keeps query strings (a different
 * `?id=` is a different page). Falls back to the trimmed input when unparseable.
 */
export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url, "http://placeholder.local");
    const path = u.pathname.replace(/\/+$/, "");
    return `${u.hostname.toLowerCase()}${path}${u.search}`;
  } catch {
    return url.trim().replace(/\/+$/, "");
  }
}

/**
 * Citation grounding for a synthesis answer: how well the cited sources overlap
 * the question's expected sources, matched by normalized URL (prose citations
 * are URL-keyed). Precision = cited∩expected / distinct cited; recall =
 * cited∩expected / distinct expected. Mirrors `ndcgAtK`: empty expected → recall
 * 0 (nothing to ground toward); no citations → precision 0.
 */
export function citationMetrics(
  citations: EvalCitation[],
  expected: ExpectedSource[],
): CitationScore {
  const expectedUrls = new Set(
    expected
      .map((e) => e.url)
      .filter((u): u is string => !!u)
      .map(normalizeUrl),
  );
  const citedUrls = new Set(citations.map((c) => normalizeUrl(c.url)));
  let overlap = 0;
  for (const u of citedUrls) if (expectedUrls.has(u)) overlap++;
  return {
    precision: citedUrls.size === 0 ? 0 : overlap / citedUrls.size,
    recall: expectedUrls.size === 0 ? 0 : overlap / expectedUrls.size,
  };
}
