/**
 * Tool resolution for an MCP server instance. Every server is template-backed:
 * resolve operator parameters and `template.materialize(...)`
 * (`materializeServerTools`).
 *
 * Endpoints are pure transport; per-tool rows no longer exist. Adding a new
 * tool kind means defining it in `src/lib/mcp/tools/...` and emitting it from
 * a template (see `src/mcp-templates/`).
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mcpServer } from "@/lib/db/schema";
import type { ToolDefinition } from "./types";
import { materializeServerTools } from "./templates/materialize";
import type { ToolContext } from "./templates/types";
import type { ToolDeps } from "./server";

// Side-effect import: registers every built-in MCP template. Must run before
// any request asks for a template-backed server's tools.
import "@/mcp-templates";

export type ToolsForServerOptions = {
  /**
   * The resolved api_key's collection ceiling. When non-null, every retrieval
   * tool's `collectionIds` (and qa's `pinnedCollectionIds`) is intersected with
   * this set at build time, and a retrieval tool clamped to zero collections is
   * dropped. Null/absent ⇒ no clamp (unscoped/legacy key, oauth/none, playground).
   */
  collectionCeiling?: string[] | null;
  /**
   * The grant's content-tag slice (`api_key.knowledge_tags`). When non-null,
   * every tag-capable retrieval tool is built with it as its `tags` ceiling.
   */
  tagCeiling?: string[] | null;
};

export async function toolsForMcpServer(
  mcpServerId: string,
  ctx: ToolContext,
  toolDeps: ToolDeps = {},
  opts: ToolsForServerOptions = {},
): Promise<ToolDefinition[]> {
  const [server] = await db
    .select({
      id: mcpServer.id,
      templateId: mcpServer.templateId,
      parameterValues: mcpServer.parameterValues,
      toolOverrides: mcpServer.toolOverrides,
    })
    .from(mcpServer)
    .where(eq(mcpServer.id, mcpServerId))
    .limit(1);
  if (!server) return [];

  return materializeServerTools(
    {
      id: server.id,
      templateId: server.templateId,
      parameterValues: server.parameterValues,
      toolOverrides: server.toolOverrides,
    },
    ctx,
    toolDeps,
    { collectionCeiling: opts.collectionCeiling ?? null, tagCeiling: opts.tagCeiling ?? null },
  );
}
