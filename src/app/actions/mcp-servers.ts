"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth/session";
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
  rotateMcpServerBearer,
  updateMcpServer,
  updateMcpServerTool,
} from "@/lib/mcp/mcp-servers";
import { withAudit } from "@/lib/audit/audited";

export async function listMcpServersAction() {
  await requireSession();
  return listMcpServers();
}

export async function loadMcpServerAction(slug: string) {
  await requireSession();
  return loadMcpServerBySlug(slug);
}

export async function createMcpServerAction(input: unknown) {
  await requireSession();
  const parsed = McpServerCreateSchema.parse(input);
  return withAudit(
    { action: "admin.mcp_server.create", targetType: "mcp_server", params: parsed },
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
  await requireSession();
  const parsed = McpServerUpdateSchema.parse(input);
  return withAudit(
    {
      action: "admin.mcp_server.update",
      targetType: "mcp_server",
      targetId: slug,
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
  await requireSession();
  return withAudit(
    {
      action: "admin.mcp_server.delete",
      targetType: "mcp_server",
      targetId: slug,
      params: { slug },
    },
    async () => {
      const id = await deleteMcpServerBySlug(slug);
      revalidatePath("/mcp-servers");
      return { found: id !== null };
    },
  );
}

export async function rotateMcpServerBearerAction(id: string) {
  await requireSession();
  return withAudit(
    {
      action: "admin.mcp_server.rotate_bearer",
      targetType: "mcp_server",
      targetId: id,
      params: { id },
    },
    async () => {
      const rotated = await rotateMcpServerBearer(id);
      if (!rotated) throw new Error(`mcp_server ${id} not found`);
      revalidatePath("/mcp-servers");
      return rotated;
    },
  );
}

export async function listToolsAction(mcpServerId: string) {
  await requireSession();
  return listToolsForMcpServer(mcpServerId);
}

export async function addToolAction(mcpServerId: string, input: unknown) {
  await requireSession();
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
  await requireSession();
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
  await requireSession();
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
