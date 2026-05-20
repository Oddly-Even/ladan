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
 * Sized for the spec-conformant envelope (one summary text block + one
 * `type: "resource"` block per hit with `_meta.eneoknowledge.*` citation
 * fields). Worst-case top_k=25 with ~600-byte snippets fits inside.
 */
export const SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES = 24_576;
