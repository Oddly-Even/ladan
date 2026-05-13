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
import { toolsForMcpServer } from "./tool-registry";
import type { SearchDeps } from "./search-service";

export type CreateMcpServerOptions = {
  mcpServerId: string;
  searchDeps?: SearchDeps;
};

export async function createMcpServerInstance(opts: CreateMcpServerOptions): Promise<McpServer> {
  const server = new McpServer({ name: "eneo-knowledge", version: "0.1.0" });
  const tools = await toolsForMcpServer(opts.mcpServerId, opts.searchDeps);
  for (const tool of tools) tool.register(server);
  return server;
}
