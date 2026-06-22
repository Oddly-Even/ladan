/**
 * `search_feeds` tool kind — search over a Collection's RSS/Atom feed entries,
 * returning structured records per entry (title, link, publish date, author,
 * categories, source feed, snippet) instead of raw chunks.
 *
 * Two modes, because feed questions are both topical and temporal:
 *   - With a `query`: semantic kNN over the `feed_entry` derived tables,
 *     ranked by relevance (or by date when `sort=recent`).
 *   - Without a `query`: a recency listing — latest entries first, straight
 *     from `source_document` (no embedding needed).
 * `since` / `until` (publish-date range) and `category` filters apply to both.
 *
 * `search_knowledge` still covers feed entries as free-text via its
 * `feed_entry` type filter; this tool is the feed-shaped, date-aware surface.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  kNNOverCollections,
  listRecentFeedEntries,
  type RawSearchHit,
  type SearchDeps,
} from "@/lib/mcp/search-service";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { AuthorityTier } from "@/lib/authority/tiers";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { FeedEntryMetadataSchema, isFeedMetadata } from "@oddly-even/kravla";

export const SEARCH_FEEDS_KIND = "search_feeds";

// A pure search/listing tool: read-only, non-destructive. Without this the
// read-only-only filter (e.g. the public completion-endpoint runner) drops it.
const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export const SearchFeedsConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
});
export type SearchFeedsConfig = z.infer<typeof SearchFeedsConfigSchema>;

const DEFAULT_DESCRIPTION =
  "Search RSS/Atom feed entries in this knowledge base. Provide a `query` for topical search, or omit it to list the most recent entries. Filter by publish date (`since`/`until`, ISO-8601) or `category`. Returns structured records — title, link, published date, author, categories, source feed, and a snippet.";

const SNIPPET_MAX = 280;
const RESPONSE_CAP_BYTES = 6_144;

const inputSchema = {
  query: z
    .string()
    .min(1)
    .max(512)
    .optional()
    .describe(
      "Topic to search for across feed entries. Omit to list the latest entries by publish date.",
    ),
  sort: z
    .enum(["relevance", "recent"])
    .optional()
    .describe(
      "Ordering. Defaults to `relevance` when `query` is set, else `recent` (newest first). Set `recent` with a `query` to get topical matches ordered by date.",
    ),
  since: z
    .string()
    .optional()
    .describe("Only entries published on/after this ISO-8601 date or datetime."),
  until: z
    .string()
    .optional()
    .describe("Only entries published on/before this ISO-8601 date or datetime."),
  category: z
    .string()
    .optional()
    .describe("Only entries tagged with this feed category (exact match)."),
  top_k: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(10)
    .describe("Number of entries to return (1-50)."),
};

/** One feed entry result. snake_case to match the other search tools. */
export type FeedHit = {
  title: string | null;
  link: string | null;
  published: string | null;
  updated: string | null;
  author: string | null;
  categories: string[];
  source: string | null;
  snippet: string;
  /** Provenance/integrity tier of the feed source (see `src/lib/authority/tiers.ts`). */
  authority_tier: AuthorityTier;
  /** Relevance score for semantic results; null for recency listings. */
  score: number | null;
};

export type BuildSearchFeedsArgs = {
  toolName: string;
  config: SearchFeedsConfig;
  title?: string;
  description?: string;
  searchDeps?: SearchDeps;
};

export function buildSearchFeedsTool(args: BuildSearchFeedsArgs): ToolDefinition {
  const title = args.title ?? args.toolName;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  return {
    name: args.toolName,
    title,
    description,
    inputSchema,
    annotations: READ_ONLY_ANNOTATIONS,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { title, description, inputSchema, annotations: READ_ONLY_ANNOTATIONS },
        async ({ query, sort, since, until, category, top_k }) => {
          const effectiveSort = sort ?? (query ? "relevance" : "recent");

          let hits: FeedHit[];
          if (query) {
            // Over-fetch chunk hits; multiple chunks can map to one entry.
            const raw = await kNNOverCollections(
              args.config.collectionIds,
              query,
              Math.min(top_k * 4, 100),
              args.searchDeps,
              ["feed_entry"],
            );
            let projected = projectToFeeds(raw, { withScore: true });
            projected = projected.filter((h) => withinFilters(h, { since, until, category }));
            if (effectiveSort === "recent") {
              projected.sort((a, b) => compareByPublishedDesc(a, b));
            }
            hits = projected.slice(0, top_k);
          } else {
            const raw = await listRecentFeedEntries(args.config.collectionIds, {
              since,
              until,
              category,
              topK: top_k,
            });
            hits = projectToFeeds(raw, { withScore: false }).slice(0, top_k);
          }

          const text = capJson(JSON.stringify({ results: hits }), RESPONSE_CAP_BYTES, hits);
          return { content: [{ type: "text", text }] };
        },
      );
    },
  };
}

export function withinFilters(
  h: FeedHit,
  f: { since?: string; until?: string; category?: string },
): boolean {
  if (f.since && (!h.published || h.published < f.since)) return false;
  if (f.until && (!h.published || h.published > f.until)) return false;
  if (f.category && !h.categories.includes(f.category)) return false;
  return true;
}

function compareByPublishedDesc(a: FeedHit, b: FeedHit): number {
  // Nulls sort last; ISO strings compare chronologically as text.
  if (a.published === b.published) return 0;
  if (!a.published) return 1;
  if (!b.published) return -1;
  return a.published < b.published ? 1 : -1;
}

export function projectToFeeds(raw: RawSearchHit[], opts: { withScore: boolean }): FeedHit[] {
  // Collapse multi-chunk hits to one row per entry, keeping the best score.
  const bestByUrl = new Map<string, RawSearchHit>();
  for (const r of raw) {
    const existing = bestByUrl.get(r.source_url);
    if (!existing || r.score > existing.score) bestByUrl.set(r.source_url, r);
  }
  const ranked = [...bestByUrl.values()].sort((a, b) => b.score - a.score);

  const hits: FeedHit[] = [];
  for (const r of ranked) {
    if (!isFeedMetadata(r.page_metadata)) continue;
    const meta = FeedEntryMetadataSchema.parse(r.page_metadata);
    hits.push({
      title: r.title,
      link: meta.link ?? r.source_url,
      published: meta.published,
      updated: meta.updated,
      author: meta.author,
      categories: meta.categories,
      source: meta.feedTitle,
      snippet: snippet(r.text),
      authority_tier: r.authority_tier,
      score: opts.withScore ? r.score : null,
    });
  }
  return hits;
}

function snippet(text: string): string {
  const trimmed = text.trim();
  return trimmed.length <= SNIPPET_MAX ? trimmed : trimmed.slice(0, SNIPPET_MAX).trimEnd() + "…";
}

function capJson(initial: string, cap: number, results: FeedHit[]): string {
  if (Buffer.byteLength(initial, "utf8") <= cap) return initial;
  const working = [...results];
  while (working.length > 0) {
    working.pop();
    const candidate = JSON.stringify({ results: working });
    if (Buffer.byteLength(candidate, "utf8") <= cap) return candidate;
  }
  return JSON.stringify({ results: [] });
}
