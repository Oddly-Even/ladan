/**
 * Pure constants for the `search_knowledge` tool kind. Lives in its own
 * module so client components (the playground dialog) can pull just these
 * values without dragging the rest of `search-knowledge.ts` — which
 * transitively imports the Postgres driver — into the browser bundle.
 *
 * `search-knowledge.ts` re-exports these so existing server-side imports
 * keep their stable surface; the client-side surface is this file directly.
 */

export const SEARCH_KNOWLEDGE_KIND = "search_knowledge";

/**
 * Default wire-format byte cap for the `search_knowledge` tool response.
 * Operators override at runtime via the `SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES`
 * env var (see `src/lib/config.ts`) — typically lowered to fit an MCP host
 * that enforces a stricter tool-output ceiling than 32 KB.
 *
 * 32 KB accommodates page-expanded results where each resource block
 * carries the full page text (truncated to a dynamic per-resource budget).
 * The formatter's truncation loop drops the lowest-score resource when
 * the serialized payload exceeds the (configured) cap.
 */
export const SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES_DEFAULT = 32_768;

/**
 * Per-resource snippet ceiling. The chunker emits chunks up to ~1500 chars
 * (chunkSize=512 tokens × ~3 chars/token for Swedish text); the previous
 * 800-char cap silently chopped the back half — e.g. a weekday-hours chunk
 * with `### Måndag … ### Torsdag` lost the Thursday rows past the cut.
 * With page expansion enabled, hits from the same page are collapsed into
 * a single result carrying the full `page.rawText`. The formatter applies
 * a dynamic per-resource budget based on the response cap and result
 * count; this constant serves as the ceiling for non-expanded chunk hits.
 */
export const SEARCH_KNOWLEDGE_SNIPPET_MAX_CHARS = 4000;
