/**
 * `search_knowledge` — Phase 1's only tool. Pinned name, pinned input shape,
 * pinned response envelope. Schema is golden-tested at
 * `tests/integration/golden/search_knowledge.json` so any drift breaks CI.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { searchKnowledge, type SearchDeps } from "@/lib/mcp/search-service";
import type { ToolContext, ToolDefinition } from "@/lib/mcp/types";

export const SEARCH_KNOWLEDGE_NAME = "search_knowledge";

const SEARCH_KNOWLEDGE_DESCRIPTION =
  "Semantic search over the knowledge collection. Returns the top_k passages most relevant to the query as JSON in a single text content item.";

const inputSchema = {
  query: z
    .string()
    .min(1)
    .max(512)
    .describe("Search query in natural language (1–512 chars)"),
  top_k: z
    .number()
    .int()
    .min(1)
    .max(25)
    .default(5)
    .describe("Number of results to return (1–25, default 5)"),
};

/**
 * eneo's MCPProxy session enforces a 4 KB cap on tool-call responses
 * (`backend/src/intric/mcp_servers/infrastructure/proxy/mcp_proxy_session.py:193`).
 * We cap at ~3.5 KB to leave margin for the MCP framing overhead.
 */
const RESPONSE_CAP_BYTES = 3_584;

export function buildSearchKnowledgeTool(searchDeps: SearchDeps = {}): ToolDefinition {
  return {
    name: SEARCH_KNOWLEDGE_NAME,
    description: SEARCH_KNOWLEDGE_DESCRIPTION,
    inputSchema,
    register(server: McpServer, ctx: ToolContext) {
      server.registerTool(
        SEARCH_KNOWLEDGE_NAME,
        {
          description: SEARCH_KNOWLEDGE_DESCRIPTION,
          inputSchema,
        },
        async ({ query, top_k }) => {
          const results = await searchKnowledge(ctx.collectionId, query, top_k, searchDeps);
          const text = capJson(JSON.stringify({ results }), RESPONSE_CAP_BYTES, results);
          return {
            content: [{ type: "text", text }],
          };
        },
      );
    },
  };
}

/**
 * Pop results off the tail until the serialized JSON fits under the cap.
 * Better than truncating mid-string — keeps the JSON parseable on eneo's
 * side and just returns fewer results.
 */
function capJson(
  initial: string,
  cap: number,
  results: { text: string; source_url: string; title: string | null; score: number }[],
): string {
  if (Buffer.byteLength(initial, "utf8") <= cap) return initial;
  const working = [...results];
  while (working.length > 0) {
    working.pop();
    const candidate = JSON.stringify({ results: working });
    if (Buffer.byteLength(candidate, "utf8") <= cap) return candidate;
  }
  return JSON.stringify({ results: [] });
}
