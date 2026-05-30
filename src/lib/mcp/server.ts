/**
 * Per-MCP-server factory. Each request to `/mcp/{slug}` resolves the
 * `mcp_server` row via `proxy.ts` (bearer-auth + slug → server id), then
 * spins up a fresh McpServer instance with the server's configured tools.
 *
 * Phase 1 is stateless — no `sessionIdGenerator`, no event store. Sessions
 * become useful only for long-running streaming tools, which Phase 1's
 * `search_knowledge` is not.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { instrumentToolHandlers } from "./instrument";
import { toolsForMcpServer } from "./tool-registry";
import type { SearchDeps } from "./search-service";
import type { QaGraphDeps } from "@/lib/llm/graphs/qa";
import type { SummarizeGraphDeps } from "@/lib/llm/graphs/summarize";
import type { DeepRetrieveGraphDeps } from "@/lib/llm/graphs/deep-retrieve";
import type { RerankDeps } from "./rerank-service";
import type { IngestUrlDeps } from "./tools/file-workbench/ingest-url";
import type { ToolContext } from "./templates/types";

/**
 * Per-tool-kind test-injection seams. Production callers (the MCP route
 * handler) omit this — production tools use real provider factories. Tests
 * pass deterministic embedders / chat fakes here. Each future tool kind
 * with non-trivial dependencies extends this bag.
 */
export type ToolDeps = {
  searchDeps?: SearchDeps;
  qaGraphDeps?: QaGraphDeps;
  summarizeGraphDeps?: SummarizeGraphDeps;
  deepRetrieveGraphDeps?: DeepRetrieveGraphDeps;
  rerankDeps?: RerankDeps;
  ingestUrlDeps?: IngestUrlDeps;
};

export type CreateMcpServerOptions = {
  mcpServerId: string;
  /**
   * Per-request context built from the route handler's HTTP request. Carries
   * the client-supplied `Mcp-Session-Id` and other request-scoped fields so
   * tools registered in this McpServer instance close over them.
   */
  ctx: ToolContext;
  toolDeps?: ToolDeps;
  /** @deprecated Pass via `toolDeps.searchDeps` — kept for back-compat. */
  searchDeps?: SearchDeps;
};

export async function createMcpServerInstance(opts: CreateMcpServerOptions): Promise<McpServer> {
  const server = new McpServer({ name: "ladan", version: "0.1.0" });
  // Patch registerTool so every tool handler runs inside a
  // `mcp.tool.handler` span. Must run before any `tool.register(server)`.
  instrumentToolHandlers(server);
  const toolDeps: ToolDeps = {
    searchDeps: opts.toolDeps?.searchDeps ?? opts.searchDeps,
    qaGraphDeps: opts.toolDeps?.qaGraphDeps,
    summarizeGraphDeps: opts.toolDeps?.summarizeGraphDeps,
    deepRetrieveGraphDeps: opts.toolDeps?.deepRetrieveGraphDeps,
    rerankDeps: opts.toolDeps?.rerankDeps,
    ingestUrlDeps: opts.toolDeps?.ingestUrlDeps,
  };
  const tools = await toolsForMcpServer(opts.mcpServerId, opts.ctx, toolDeps);
  for (const tool of tools) tool.register(server);
  return server;
}
