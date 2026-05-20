/**
 * `search_knowledge` tool kind. Each MCP server may attach 0+ instances of
 * this tool; each instance has a wire-format `toolName` (what the MCP
 * client sees) and a config `{ collectionIds: <uuid>[] }` that pins the
 * set of Collections it searches across. So one MCP server can expose:
 *   - `search_knowledge`         → Collections A + B (same embedding model)
 *   - `search_knowledge_other`   → Collection C
 * …with eneo listing them as two distinct tools the LLM can pick from.
 *
 * Invariant: all `collectionIds` in one tool must share the same
 * `embedding_model_id`. Validated at write time (see `addToolToMcpServer`)
 * AND defense-in-depth at search time (see `searchKnowledge`). Operators
 * with cross-model needs create separate tools.
 *
 * The input/output schema is pinned and CI-tested against
 * `tests/integration/golden/search_knowledge.json` so adding new tool
 * NAMES doesn't drift the SHAPE.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { searchKnowledge, type SearchDeps, type SearchHit } from "@/lib/mcp/search-service";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { ToolDefinition } from "@/lib/mcp/types";
import {
  SEARCH_KNOWLEDGE_KIND,
  SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES,
  SEARCH_KNOWLEDGE_SNIPPET_MAX_CHARS,
} from "./search-knowledge-meta";

// Re-exported so existing server-side imports (`@/lib/mcp/tools/search-knowledge`)
// keep their surface. Client components should import the pure constants
// directly from `./search-knowledge-meta` to avoid pulling this module
// (which has Node-only transitive deps via search-service → db/client).
export { SEARCH_KNOWLEDGE_KIND, SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES };

export const SearchKnowledgeConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
});
export type SearchKnowledgeConfig = z.infer<typeof SearchKnowledgeConfigSchema>;

const DEFAULT_DESCRIPTION =
  "Semantic search over a knowledge collection. Pass a SHORT keyword query (3-8 words) that captures the topic of the user's question — do NOT echo the question verbatim and do NOT repeat words. Returns the top_k matching passages as a text summary plus one `resource` content block per hit; resource URIs and `_meta.eneoknowledge.*` carry citation metadata.";

/**
 * Pinned input schema for the `search_knowledge` tool. Exported so the
 * operator playground (`src/app/actions/tool-playground.ts`) can parse
 * incoming params against the SAME constraints the MCP wire uses — no
 * drift between "what the LLM submits" and "what the playground submits".
 */
export const SearchKnowledgeInputSchema = z.object({
  query: z
    .string()
    .min(1)
    .max(512)
    .describe(
      "3-8 keywords describing the topic to retrieve. Avoid full sentences and repeated words.",
    ),
  top_k: z
    .number()
    .int()
    .min(1)
    .max(25)
    .default(5)
    .describe("Number of results to return (1-25, default 5)"),
});

export type BuildSearchKnowledgeArgs = {
  toolName: string;
  config: SearchKnowledgeConfig;
  description?: string;
  searchDeps?: SearchDeps;
  /**
   * MCP request context — when supplied, the tool stamps `mcp_server_id`
   * on the `usage_event` row so per-server cost rollups work. Optional
   * for backwards-compat with playground / runTool which doesn't have
   * the MCP HTTP context.
   */
  ctx?: ToolContext;
};

export function buildSearchKnowledgeTool(args: BuildSearchKnowledgeArgs): ToolDefinition {
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const inputSchema = SearchKnowledgeInputSchema.shape;
  return {
    name: args.toolName,
    description,
    inputSchema,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { description, inputSchema },
        async ({ query, top_k }, extra) => {
          const hits = await searchKnowledge(
            {
              collectionIds: args.config.collectionIds,
              query,
              topK: top_k,
              attribution: args.ctx
                ? {
                    mcpServerId: args.ctx.mcpServerId,
                    mcpSessionId: typeof extra?.sessionId === "string" ? extra.sessionId : null,
                    toolName: args.toolName,
                  }
                : undefined,
            },
            args.searchDeps,
          );
          return formatSearchKnowledgeResponse(hits, query);
        },
      );
    },
  };
}

/**
 * Single source of truth for the spec-conformant MCP wire payload the LLM
 * receives. Used by:
 *   - `buildSearchKnowledgeTool` for the actual MCP response
 *   - the operator playground action so the "LLM view" tab shows the same
 *     bytes the LLM would actually consume (after `JSON.stringify`).
 *
 * Shape: a leading `type: "text"` summary block (clean natural language, no
 * eneo-internal markup) followed by one `type: "resource"` block per hit
 * with `_meta.eneoknowledge.*` citation metadata under a namespaced key.
 * Resource URIs are the stable citation identity — `page.url` for crawl
 * hits, `eneo-knowledge://collection/{slug}/file/{id}#chunk-{cid}` for
 * collection-scoped file hits.
 *
 * Truncation: when the serialized payload exceeds the cap, the lowest-score
 * resource is dropped (and rebuilt-from in the text summary) until the
 * payload fits. `_meta.eneoknowledge.truncated` flips to `true` on the
 * CallToolResult itself when any resource was dropped.
 */
export function formatSearchKnowledgeResponse(hits: SearchHit[], query: string): CallToolResult {
  let working = hits;
  let truncated = false;
  // Hits arrive sorted by score desc — popping from the tail drops the
  // lowest-relevance result first.
  while (true) {
    const result = buildResult(working, query, truncated);
    if (Buffer.byteLength(JSON.stringify(result), "utf8") <= SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES) {
      return result;
    }
    if (working.length === 0) return result;
    working = working.slice(0, -1);
    truncated = true;
  }
}

function buildResult(hits: SearchHit[], query: string, truncated: boolean): CallToolResult {
  const summary = buildSummaryText(hits, query);
  const resources = hits.map(toResourceBlock);
  const result: CallToolResult = {
    content: [{ type: "text", text: summary }, ...resources],
    isError: false,
  };
  if (truncated) {
    result._meta = { "eneoknowledge.truncated": true };
  }
  return result;
}

function buildSummaryText(hits: SearchHit[], query: string): string {
  if (hits.length === 0) {
    return `Inga träffar för "${query}".`;
  }
  // Lean TOC: title + locator only. The matched snippet text lives in the
  // sibling `resource.text` field of each hit's resource block — duplicating
  // it here would burn the LLM's context budget twice for zero new
  // information. Matches the standard pattern of `file_search`-style RAG
  // tools (filesystem MCP, Brave, etc.).
  const header = `Found ${hits.length} relevant passage${hits.length === 1 ? "" : "s"} for "${query}":`;
  const lines = hits.map((hit, idx) => `${idx + 1}. ${attributionFor(hit)}`);
  return [header, ...lines].join("\n");
}

function attributionFor(hit: SearchHit): string {
  const label = hit.title?.trim().length ? `"${hit.title}"` : hostnameOf(hit.source_url);
  const locator = locatorFor(hit);
  return locator ? `From ${label} → ${locator}` : `From ${label}`;
}

function locatorFor(hit: SearchHit): string | null {
  if (hit.pageRange) {
    return hit.pageRange.includes("-") ? `pages ${hit.pageRange}` : `page ${hit.pageRange}`;
  }
  const section = sectionFor(hit);
  return section ?? null;
}

/**
 * Best-available section label for a hit:
 *   - Files: `chunk.section` is populated at ingest time (DOCX heading path).
 *   - Crawl pages: not stored on the chunk row; we parse the first H2–H6
 *     heading inside the chunk body. The contextual-chunking prefix
 *     (`# {page title}\n\n`) is an H1, so the {2,6} bound skips it.
 *
 * Returns `null` when nothing usable is present — common for chunks that
 * the splitter cut mid-paragraph with no heading inside the boundary.
 */
function sectionFor(hit: SearchHit): string | null {
  if (hit.section) return hit.section;
  return nearestHeading(hit.text);
}

function nearestHeading(text: string): string | null {
  // Scan line by line; markdown headings are anchored at start-of-line. The
  // chunker's `# {title}\n\n` prefix is H1, excluded by the `{2,6}` repeat.
  for (const line of text.split("\n")) {
    const m = /^(#{2,6})\s+(.+?)\s*$/.exec(line);
    if (m && m[2]) return m[2];
  }
  return null;
}

function toResourceBlock(hit: SearchHit): CallToolResult["content"][number] {
  const meta: Record<string, unknown> = {
    "eneoknowledge.title": hit.title ?? hostnameOf(hit.source_url),
    "eneoknowledge.sourceType": hit.sourceType,
    "eneoknowledge.sourceId": hit.sourceId,
    "eneoknowledge.score": hit.score,
  };
  if (hit.sourceType === "file") {
    meta["eneoknowledge.chunkId"] = hit.chunkId;
    if (hit.pageRange) meta["eneoknowledge.pageRange"] = hit.pageRange;
  } else {
    if (hit.pageId) meta["eneoknowledge.pageId"] = hit.pageId;
    if (hit.crawledAt) meta["eneoknowledge.crawledAt"] = hit.crawledAt;
  }
  // Section applies to both source types. Files carry it from the DB
  // (DOCX heading path); crawl pages derive it from the first heading
  // inside the chunk body. Lets consumers (e.g. eneo's reference pill)
  // disambiguate multiple hits from the same source page.
  const section = sectionFor(hit);
  if (section) meta["eneoknowledge.section"] = section;
  return {
    type: "resource",
    resource: {
      uri: citationUriFor(hit),
      mimeType: hit.mimeType,
      text: truncateSnippet(hit.text),
      _meta: meta,
    },
  };
}

function truncateSnippet(text: string): string {
  if (text.length <= SEARCH_KNOWLEDGE_SNIPPET_MAX_CHARS) return text;
  // Reserve one char for the ellipsis so the visible length stays at the cap.
  return text.slice(0, SEARCH_KNOWLEDGE_SNIPPET_MAX_CHARS - 1).trimEnd() + "…";
}

function citationUriFor(hit: SearchHit): string {
  if (hit.sourceType === "crawl-page") return hit.source_url;
  // File hits: build the eneo-knowledge:// scheme using the collection slug
  // when available. Session-scoped files (no collection) fall back to the
  // internal source_url; they shouldn't appear in search_knowledge results
  // in practice but the fallback keeps the URI well-formed if they do.
  if (hit.collectionSlug) {
    return `eneo-knowledge://collection/${hit.collectionSlug}/file/${hit.sourceId}#chunk-${hit.chunkId}`;
  }
  return hit.source_url;
}

function hostnameOf(url: string): string {
  try {
    return new URL(url, "http://placeholder.local").hostname;
  } catch {
    return url;
  }
}
