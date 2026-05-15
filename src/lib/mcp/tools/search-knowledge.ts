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
import { searchKnowledge, type SearchDeps } from "@/lib/mcp/search-service";
import type { ToolDefinition } from "@/lib/mcp/types";

export const SEARCH_KNOWLEDGE_KIND = "search_knowledge";

export const SearchKnowledgeConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
});
export type SearchKnowledgeConfig = z.infer<typeof SearchKnowledgeConfigSchema>;

const DEFAULT_DESCRIPTION =
  "Semantic search over the knowledge collection. Returns the top_k passages most relevant to the query as JSON in a single text content item.";

const inputSchema = {
  query: z.string().min(1).max(512).describe("Search query in natural language (1-512 chars)"),
  top_k: z
    .number()
    .int()
    .min(1)
    .max(25)
    .default(5)
    .describe("Number of results to return (1-25, default 5)"),
};

const RESPONSE_CAP_BYTES = 3_584;

export type BuildSearchKnowledgeArgs = {
  toolName: string;
  config: SearchKnowledgeConfig;
  description?: string;
  searchDeps?: SearchDeps;
};

export function buildSearchKnowledgeTool(args: BuildSearchKnowledgeArgs): ToolDefinition {
  const description = args.description ?? DEFAULT_DESCRIPTION;
  return {
    name: args.toolName,
    description,
    inputSchema,
    register(server: McpServer) {
      server.registerTool(args.toolName, { description, inputSchema }, async ({ query, top_k }) => {
        const hits = await searchKnowledge(
          args.config.collectionIds,
          query,
          top_k,
          args.searchDeps,
        );
        const results = hits.map(formatHit);
        const text = capJson(JSON.stringify({ results }), RESPONSE_CAP_BYTES, results);
        return { content: [{ type: "text", text }] };
      });
    },
  };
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
