/**
 * Tool resolution for an MCP server instance — routes by the server's shape:
 *   - Universal endpoint (`kind='universal'`) → the full dynamic tool surface
 *     over all collections of its embedding model
 *     (`materializeUniversalServerTools`).
 *   - Template-backed server (`template_id` set) → resolve operator parameters
 *     and `template.materialize(...)` (`materializeServerTools`).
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
import { materializeUniversalServerTools } from "./templates/universal";
import type { ToolContext } from "./templates/types";
import type { ToolDeps } from "./server";
import type { ApiKeyModelOverrides } from "@/lib/auth/api-keys";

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
   * The resolved api_key's model overrides (configuration, not access).
   * Honored on universal endpoints only — template-backed servers keep their
   * pinned model parameters, so the template branch deliberately ignores this.
   */
  modelOverrides?: ApiKeyModelOverrides | null;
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
      kind: mcpServer.kind,
      embeddingModelId: mcpServer.embeddingModelId,
      templateId: mcpServer.templateId,
      parameterValues: mcpServer.parameterValues,
      toolOverrides: mcpServer.toolOverrides,
    })
    .from(mcpServer)
    .where(eq(mcpServer.id, mcpServerId))
    .limit(1);
  if (!server) return [];

  // Universal endpoint: full tool surface over all collections of its embedding
  // model, resolved dynamically. The api_key ceiling does the per-consumer
  // narrowing.
  if (server.kind === "universal" && server.embeddingModelId) {
    return materializeUniversalServerTools(
      { id: server.id, embeddingModelId: server.embeddingModelId },
      ctx,
      toolDeps,
      {
        collectionCeiling: opts.collectionCeiling ?? null,
        modelOverrides: opts.modelOverrides ?? null,
      },
    );
  }

  if (server.templateId) {
    return materializeServerTools(
      {
        id: server.id,
        templateId: server.templateId,
        parameterValues: server.parameterValues,
        toolOverrides: server.toolOverrides,
      },
      ctx,
      toolDeps,
      { collectionCeiling: opts.collectionCeiling ?? null },
    );
  }

  // Endpoints are universal or template-backed — nothing else materializes.
  return [];
}
