/**
 * Search preview for question authoring. Runs a real `searchKnowledge` across the
 * set's embedding-model *universe* (every collection on that model — the same
 * scope any grant/endpoint on it can reach) and projects each hit down to a
 * `PreviewHit` the picker renders — with `matchId` already resolved at the set's
 * grain, so checking a result stores exactly the id scoring will compare against.
 *
 * `expand` follows the grain: document grain searches page-level (one card per
 * document — what document-grain scoring matches on); chunk grain searches
 * chunk-level. Results are de-duped by `matchId`, keeping the highest score.
 */
import { searchKnowledge, type SearchDeps, type SearchHit } from "@/lib/mcp/search-service";
import { hitMatchId } from "./metrics";
import type { MatchGrain, PreviewHit } from "./types";

const SNIPPET_MAX_CHARS = 320;

export type PreviewEvalSearchInput = {
  /** Every collection on the set's embedding model — the searchable universe. */
  collectionIds: string[];
  embeddingModelId: string;
  grain: MatchGrain;
  query: string;
  topK?: number;
};

function hostnameOf(url: string): string {
  try {
    return new URL(url, "http://placeholder.local").hostname;
  } catch {
    return url;
  }
}

function locatorOf(hit: SearchHit): string | null {
  if (hit.pageRange)
    return hit.pageRange.includes("-") ? `pp. ${hit.pageRange}` : `p. ${hit.pageRange}`;
  return hit.section ?? null;
}

function toPreviewHit(hit: SearchHit, grain: MatchGrain): PreviewHit {
  const label = hit.title?.trim().length ? hit.title.trim() : hostnameOf(hit.source_url);
  const snippet =
    hit.text.length > SNIPPET_MAX_CHARS
      ? hit.text.slice(0, SNIPPET_MAX_CHARS - 1).trimEnd() + "…"
      : hit.text;
  return {
    matchId: hitMatchId(hit, grain),
    label,
    url: hit.source_url,
    snippet,
    score: hit.score,
    sourceType: hit.sourceType,
    locator: grain === "chunk" ? locatorOf(hit) : null,
  };
}

export async function previewEvalSearch(
  input: PreviewEvalSearchInput,
  deps?: SearchDeps,
): Promise<PreviewHit[]> {
  const query = input.query.trim();
  if (!query || input.collectionIds.length === 0) return [];
  const hits = await searchKnowledge(
    {
      collectionIds: input.collectionIds,
      query,
      topK: input.topK ?? 10,
      expand: input.grain === "document",
      embeddingModelId: input.embeddingModelId,
      attribution: { collectionId: input.collectionIds[0] ?? null, toolName: "eval-author" },
    },
    deps,
  );

  // De-dupe by resolved match id, keeping the highest-scoring occurrence. Broad
  // mode already collapses to one hit per document, but chunk mode can surface
  // several chunks that resolve to the same id under some grains.
  const byId = new Map<string, PreviewHit>();
  for (const hit of hits) {
    const pv = toPreviewHit(hit, input.grain);
    const existing = byId.get(pv.matchId);
    if (!existing || pv.score > existing.score) byId.set(pv.matchId, pv);
  }
  return [...byId.values()].sort((a, b) => b.score - a.score);
}
