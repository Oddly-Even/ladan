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
 * Wire-format byte cap for the `search_knowledge` tool response.
 *
 * Matches the de facto norm for RAG-style MCP retrieval tools: a focused
 * payload that competes politely with the rest of the LLM's context
 * budget. Most chat platforms (eneo included) cap tool output around
 * 10K chars; bumping this higher just to fit fatter payloads is treating
 * the symptom — the right answer is small chunks + truncated snippets,
 * which is what `formatSearchKnowledgeResponse` now produces.
 */
export const SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES = 10_240;

/**
 * Per-resource snippet ceiling. The chunker emits chunks up to ~1500 chars
 * (chunkSize=512 tokens × ~3 chars/token for Swedish text); the previous
 * 800-char cap silently chopped the back half — e.g. a weekday-hours chunk
 * with `### Måndag … ### Torsdag` lost the Thursday rows past the cut.
 * Carrying the full chunk preserves all entity-anchored facts the
 * embedding picked up. Top_k=5 × 1500 ≈ 7.5 KB, still under the 10 KB
 * response cap; multi-byte Swedish chars push bytes higher but the
 * outer truncation loop drops the lowest-score resource if it overflows.
 */
export const SEARCH_KNOWLEDGE_SNIPPET_MAX_CHARS = 1500;
