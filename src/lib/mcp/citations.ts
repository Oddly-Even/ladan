/**
 * The uniform structured-citation contract shared by every retrieval and
 * synthesis tool. `search_knowledge`, `deep_retrieve`, `overview`,
 * `deep_research`, and `file_workbench_qa` all expose their cited sources as a
 * `structuredContent.citations` array of this shape, so a host renders a
 * sources list (or maps to AI SDK Elements' Sources / Inline Citation) without
 * special-casing each tool. Tools may add fields (qa carries `page_range` +
 * `images`); the core five are always present and derived identically.
 *
 * This is additive structured output — the model-visible attribution still
 * rides in each `resource` block's text (search/retrieve) or the `[n]` markers
 * in the prose (synthesis); `citations` is the machine-readable mirror.
 */
import type { SearchHit } from "@/lib/mcp/search-service";
import type { AuthorityTier } from "@/lib/authority/tiers";

export type RetrievalCitation = {
  /** 1-based index, matching the source's position in the result/answer. */
  n: number;
  title: string | null;
  /** Stable source identity: the page URL, or a `ladan://…` collection URI. */
  source_url: string;
  section: string | null | undefined;
  score: number;
  /** Provenance/integrity tier of the cited source (see `src/lib/authority/tiers.ts`). */
  authority_tier: AuthorityTier;
};

/**
 * Project search hits to the uniform citation shape, numbering them 1..n in
 * order. Pass the hits in the exact order they appear in the result so `n`
 * lines up with what the client renders (synthesis tools filter/renumber
 * first, then call this on the kept set).
 */
export function hitsToCitations(hits: SearchHit[]): RetrievalCitation[] {
  return hits.map((hit, i) => ({
    n: i + 1,
    title: hit.title,
    source_url: hit.source_url,
    section: hit.section,
    score: hit.score,
    authority_tier: hit.authorityTier,
  }));
}
