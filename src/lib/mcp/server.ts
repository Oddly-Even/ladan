/**
 * Per-Collection MCP server factory. Each request to `/mcp/{slug}` resolves
 * the Collection via `proxy.ts` (bearer-auth + slug → collection_id), then
 * spins up a fresh McpServer instance with that Collection's tools.
 *
 * Phase 1 is **stateless**: no `sessionIdGenerator`, no event store. Eneo's
 * MCP client sends one request, gets one response, done. Stateful sessions
 * (resumable streams) become useful only for long-running tool calls that
 * stream incremental results — not the case for `search_knowledge`.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { toolsForCollection } from "./tool-registry";
import type { SearchDeps } from "./search-service";

export type CreateMcpServerOptions = {
  collectionId: string;
  embeddingModelId: string;
  searchDeps?: SearchDeps;
};

export function createMcpServer(opts: CreateMcpServerOptions): McpServer {
  const server = new McpServer({
    name: "eneo-knowledge",
    version: "0.1.0",
  });

  const tools = toolsForCollection(opts.collectionId, opts.searchDeps);
  for (const tool of tools) {
    tool.register(server, {
      collectionId: opts.collectionId,
      embeddingModelId: opts.embeddingModelId,
    });
  }

  return server;
}
