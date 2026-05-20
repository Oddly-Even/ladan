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
 * Per-resource snippet ceiling. Cap matches OpenAI `file_search`'s typical
 * chunk size and most MCP retrieval servers in the wild — long enough to
 * carry the matched paragraph in a preview UI, short enough that top_k=5
 * fits comfortably under the response cap. The chunker upstream may emit
 * larger chunks for embedding quality; this trims the wire view only.
 */
export const SEARCH_KNOWLEDGE_SNIPPET_MAX_CHARS = 800;
