/**
 * Shared types for the MCP tool layer.
 *
 * An MCP server's tool list is resolved from `mcp_server_tool` rows at
 * request time. Each row carries a `toolKind` (the implementation), a
 * `toolName` (wire-format identifier the MCP client sees), and a `config`
 * JSON blob whose shape is validated per kind. The registry pattern lets
 * future tool kinds (map-reduce, MCP-proxy, document summarization, …)
 * register without API-surface churn.
 */
import type { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

/**
 * A concrete tool ready to attach to an `McpServer` instance.
 */
export type ToolDefinition = {
  name: string;
  title: string;
  description: string;
  annotations?: ToolAnnotations;
  inputSchema: Record<string, z.ZodTypeAny>;
  /**
   * Optional result schema (a full Zod type — object, array, union, …).
   * Consumed only by code mode's `search_docs` to render a tool's `Promise<…>`
   * return type (instead of `Promise<unknown>`); tools that don't declare it
   * stay `unknown`.
   */
  outputSchema?: z.ZodTypeAny;
  register(server: McpServer): void;
};
