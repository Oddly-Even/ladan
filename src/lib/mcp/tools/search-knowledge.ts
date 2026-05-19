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
import { searchKnowledge, type SearchDeps, type SearchHit } from "@/lib/mcp/search-service";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { ToolDefinition } from "@/lib/mcp/types";
import {
  SEARCH_KNOWLEDGE_KIND,
  SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES,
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
  "Semantic search over a knowledge collection. Pass a SHORT keyword query (3-8 words) that captures the topic of the user's question — do NOT echo the question verbatim and do NOT repeat words. Returns the top_k matching passages as JSON in a single text content item.";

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
          const text = formatSearchKnowledgeResponse(hits);
          return { content: [{ type: "text", text }] };
        },
      );
    },
  };
}

/**
 * Single source of truth for the wire-format bytes the LLM receives.
 * Used by:
 *   - `buildSearchKnowledgeTool` for the actual MCP response
 *   - the operator playground action so the "LLM view" tab shows the same
 *     bytes the LLM would actually consume.
 */
export function formatSearchKnowledgeResponse(hits: SearchHit[]): string {
  const results = hits.map(formatHit);
  return capJson(JSON.stringify({ results }), SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES, results);
}

type FormattedHit = {
  text: string;
  source_url: string;
  title: string | null;
  score: number;
  /** Set only for paginated uploaded files (e.g. PDFs). LLM uses this for citations. */
  page_range?: string;
  /** Set only for files with heading structure (e.g. DOCX). */
  section?: string;
};

/**
 * Strip null locator fields so crawl-hit responses stay minimal while file
 * hits carry the citation metadata. JSON.stringify omits `undefined` —
 * leaving nulls in would noise up the response with `"page_range": null`.
 */
function formatHit(hit: {
  text: string;
  source_url: string;
  title: string | null;
  score: number;
  pageRange?: string | null;
  section?: string | null;
}): FormattedHit {
  const formatted: FormattedHit = {
    text: hit.text,
    source_url: hit.source_url,
    title: hit.title,
    score: hit.score,
  };
  if (hit.pageRange) formatted.page_range = hit.pageRange;
  if (hit.section) formatted.section = hit.section;
  return formatted;
}

function capJson(initial: string, cap: number, results: FormattedHit[]): string {
  if (Buffer.byteLength(initial, "utf8") <= cap) return initial;
  const working = [...results];
  while (working.length > 0) {
    working.pop();
    const candidate = JSON.stringify({ results: working });
    if (Buffer.byteLength(candidate, "utf8") <= cap) return candidate;
  }
  return JSON.stringify({ results: [] });
}
