"use server";

import { revalidatePath } from "next/cache";
import { z } from "@/lib/openapi/zod";
import { requireCan } from "@/lib/auth/authz";
import {
  addToolToMcpServer,
  assertCollectionsShareEmbeddingModel,
  listToolsForMcpServer,
  loadMcpServerBySlug,
  updateMcpServerTool,
  type McpServerToolRow,
} from "@/lib/mcp/mcp-servers";
import { SEARCH_KNOWLEDGE_KIND } from "@/lib/mcp/tools/search-knowledge";
import { withAudit } from "@/lib/audit/audited";

const ToolNameSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9_]+$/, "lowercase letters, digits, underscores");

const CreateSearchToolSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
  toolName: ToolNameSchema.optional(),
  description: z.string().max(1000).optional(),
});

const UpdateSearchToolSchema = z.object({
  toolId: z.uuid(),
  collectionIds: z.array(z.uuid()).min(1),
  description: z.string().max(1000).optional(),
});

function revalidate(slug: string) {
  revalidatePath("/");
  revalidatePath("/mcp-servers");
  revalidatePath(`/mcp-servers/${slug}`);
}

/**
 * Auto-pick a unique tool name for a new `search_knowledge` tool. Tool
 * names are unique within an MCP server (`mcp_server_tool_name_uq`), so on
 * collision we suffix with `_2`, `_3`, … until we find a free slot.
 *
 * Operators can override via the explicit `toolName` param — used by power
 * users who want multiple semantically distinct search surfaces on one
 * server (e.g. `search_internal` vs `search_public`).
 */
function deriveToolName(existing: McpServerToolRow[], explicit?: string): string {
  if (explicit) return explicit;
  const taken = new Set(existing.map((t) => t.toolName));
  if (!taken.has("search_knowledge")) return "search_knowledge";
  for (let i = 2; i < 100; i++) {
    const candidate = `search_knowledge_${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error("too many search_knowledge tools on this server");
}

/**
 * Create a new `search_knowledge` tool on the given MCP server, scoped to
 * one or more Collections (which must share an embedding model). Auto-picks
 * the wire name unless the operator provides one explicitly.
 */
export async function createSearchToolAction(
  mcpServerSlug: string,
  input: unknown,
): Promise<McpServerToolRow> {
  await requireCan("manage", "McpServer");
  const parsed = CreateSearchToolSchema.parse(input);
  const server = await loadMcpServerBySlug(mcpServerSlug);
  if (!server) throw new Error(`mcp_server ${mcpServerSlug} not found`);

  // Validate the invariant up-front for a clearer error than the one the
  // INSERT trigger would produce. Also matches the API surface caller's
  // expectations.
  await assertCollectionsShareEmbeddingModel(parsed.collectionIds);

  const existing = await listToolsForMcpServer(server.id);
  const toolName = deriveToolName(existing, parsed.toolName);

  return withAudit(
    {
      action: "admin.mcp_server.update",
      targetType: "mcp_server",
      targetId: server.id,
      toolName,
      params: { subtype: "search_tool.create", mcpServerSlug, ...parsed, toolName },
    },
    async () => {
      const row = await addToolToMcpServer({
        mcpServerId: server.id,
        toolKind: SEARCH_KNOWLEDGE_KIND,
        toolName,
        description: parsed.description ?? "",
        config: { collectionIds: parsed.collectionIds },
      });
      revalidate(mcpServerSlug);
      return row;
    },
  );
}

/**
 * Replace the Collection set (and optionally the description) of an
 * existing `search_knowledge` tool. The tool name is intentionally NOT
 * editable here — MCP clients cache tool descriptors by name. To rename,
 * remove and re-add.
 */
export async function updateSearchToolAction(
  mcpServerSlug: string,
  input: unknown,
): Promise<McpServerToolRow> {
  await requireCan("manage", "McpServer");
  const parsed = UpdateSearchToolSchema.parse(input);

  await assertCollectionsShareEmbeddingModel(parsed.collectionIds);

  return withAudit(
    {
      action: "admin.mcp_server.update",
      targetType: "mcp_server_tool",
      targetId: parsed.toolId,
      params: { subtype: "search_tool.update", mcpServerSlug, ...parsed },
    },
    async () => {
      const patch: { config: Record<string, unknown>; description?: string } = {
        config: { collectionIds: parsed.collectionIds },
      };
      if (parsed.description !== undefined) patch.description = parsed.description;

      const updated = await updateMcpServerTool(parsed.toolId, patch);
      if (!updated) throw new Error(`mcp_server_tool ${parsed.toolId} not found`);
      revalidate(mcpServerSlug);
      return updated;
    },
  );
}
