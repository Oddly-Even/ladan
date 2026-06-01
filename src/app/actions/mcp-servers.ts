"use server";

import { revalidatePath } from "next/cache";
import { requireCan } from "@/lib/auth/authz";
import {
  McpServerCreateSchema,
  McpServerToolAddSchema,
  McpServerToolUpdateSchema,
  McpServerUpdateSchema,
} from "@/lib/schemas/mcp-server";
import {
  addToolToMcpServer,
  createMcpServer,
  deleteMcpServerBySlug,
  deleteMcpServerTool,
  listMcpServers,
  listToolsForMcpServer,
  loadMcpServerBySlug,
  updateMcpServer,
  updateMcpServerTool,
} from "@/lib/mcp/mcp-servers";
import { withAudit } from "@/lib/audit/audited";

export async function listMcpServersAction() {
  await requireCan("manage", "McpServer");
  return listMcpServers();
}

export async function loadMcpServerAction(slug: string) {
  await requireCan("manage", "McpServer");
  return loadMcpServerBySlug(slug);
}

export async function createMcpServerAction(input: unknown) {
  await requireCan("manage", "McpServer");
  const parsed = McpServerCreateSchema.parse(input);
  return withAudit(
    {
      action: "admin.mcp_server.create",
      targetType: "mcp_server",
      resolveTargetId: (c) => c.id,
      params: parsed,
    },
    async () => {
      const created = await createMcpServer({
        slug: parsed.slug,
        name: parsed.name,
        auth: parsed.auth,
      });
      revalidatePath("/mcp-servers");
      return created;
    },
  );
}

export async function updateMcpServerAction(slug: string, input: unknown) {
  await requireCan("manage", "McpServer");
  const parsed = McpServerUpdateSchema.parse(input);
  return withAudit(
    {
      action: "admin.mcp_server.update",
      targetType: "mcp_server",
      resolveTargetId: (s) => s.id,
      params: parsed,
    },
    async () => {
      const updated = await updateMcpServer(slug, parsed);
      if (!updated) throw new Error(`mcp_server ${slug} not found`);
      revalidatePath("/mcp-servers");
      return updated;
    },
  );
}

export async function deleteMcpServerAction(slug: string) {
  await requireCan("manage", "McpServer");
  return withAudit(
    {
      action: "admin.mcp_server.delete",
      targetType: "mcp_server",
      resolveTargetId: (r) => r.id,
      params: { slug },
    },
    async () => {
      const id = await deleteMcpServerBySlug(slug);
      revalidatePath("/mcp-servers");
      return { found: id !== null, id };
    },
  );
}

export async function listToolsAction(mcpServerId: string) {
  await requireCan("manage", "McpServer");
  return listToolsForMcpServer(mcpServerId);
}

export async function addToolAction(mcpServerId: string, input: unknown) {
  await requireCan("manage", "McpServer");
  const parsed = McpServerToolAddSchema.parse(input);
  return withAudit(
    {
      // Tool-list edits are bundled under mcp_server.update; the params
      // carry a subtype tag so reporting can split them out.
      action: "admin.mcp_server.update",
      targetType: "mcp_server",
      targetId: mcpServerId,
      params: { subtype: "tool.add", ...parsed },
    },
    async () => {
      const row = await addToolToMcpServer({ mcpServerId, ...parsed });
      revalidatePath("/mcp-servers");
      return row;
    },
  );
}

export async function updateToolAction(toolId: string, input: unknown) {
  await requireCan("manage", "McpServer");
  const parsed = McpServerToolUpdateSchema.parse(input);
  return withAudit(
    {
      action: "admin.mcp_server.update",
      targetType: "mcp_server_tool",
      targetId: toolId,
      params: { subtype: "tool.update", ...parsed },
    },
    async () => {
      const updated = await updateMcpServerTool(toolId, parsed);
      if (!updated) throw new Error(`mcp_server_tool ${toolId} not found`);
      revalidatePath("/mcp-servers");
      return updated;
    },
  );
}

export async function deleteToolAction(toolId: string) {
  await requireCan("manage", "McpServer");
  return withAudit(
    {
      action: "admin.mcp_server.update",
      targetType: "mcp_server_tool",
      targetId: toolId,
      params: { subtype: "tool.delete", toolId },
    },
    async () => {
      const found = await deleteMcpServerTool(toolId);
      revalidatePath("/mcp-servers");
      return { found };
    },
  );
}
