/**
 * Shared types for the MCP tool layer.
 *
 * Phase 1 ships exactly one tool (`search_knowledge`) and every Collection
 * gets the same tool list. Phase 2+ adds a `collection_tool` table + per-
 * Collection tool selection — the registry pattern below keeps that future
 * change schema-driven, not API-shape-changing.
 */
import type { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/** Context handed to every tool handler at registration time. */
export type ToolContext = {
  collectionId: string;
  embeddingModelId: string;
};

/**
 * A tool definition. Phase 1 has these statically; Phase 2 will resolve them
 * per-Collection from `collection_tool` rows.
 */
export type ToolDefinition = {
  /** Pinned name — exposed in `tools/list` and must not drift without a phase bump. */
  name: string;
  description: string;
  /**
   * Zod shape (flat object, not `z.object`) — the MCP SDK converts this to
   * JSON Schema for the wire format.
   */
  inputSchema: Record<string, z.ZodTypeAny>;
  /**
   * Register the tool's handler on a server instance bound to the given
   * Collection. Lets a single tool implementation close over the Collection
   * context.
   */
  register(server: McpServer, ctx: ToolContext): void;
};
