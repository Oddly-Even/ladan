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
  updateMcpServer,
  updateMcpServerTool,
} from "@/lib/mcp/mcp-servers";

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
  const created = await createMcpServer(parsed);
  revalidatePath("/mcp-servers");
  return created;
}

export async function updateMcpServerAction(slug: string, input: unknown) {
  await requireSession();
  const parsed = McpServerUpdateSchema.parse(input);
  const updated = await updateMcpServer(slug, parsed);
  if (!updated) throw new Error(`mcp_server ${slug} not found`);
  revalidatePath("/mcp-servers");
  return updated;
}

export async function deleteMcpServerAction(slug: string) {
  await requireSession();
  const id = await deleteMcpServerBySlug(slug);
  revalidatePath("/mcp-servers");
  return { found: id !== null };
}

export async function listToolsAction(mcpServerId: string) {
  await requireSession();
  return listToolsForMcpServer(mcpServerId);
}

export async function addToolAction(mcpServerId: string, input: unknown) {
  await requireSession();
  const parsed = McpServerToolAddSchema.parse(input);
  const row = await addToolToMcpServer({ mcpServerId, ...parsed });
  revalidatePath("/mcp-servers");
  return row;
}

export async function updateToolAction(toolId: string, input: unknown) {
  await requireSession();
  const parsed = McpServerToolUpdateSchema.parse(input);
  const updated = await updateMcpServerTool(toolId, parsed);
  if (!updated) throw new Error(`mcp_server_tool ${toolId} not found`);
  revalidatePath("/mcp-servers");
  return updated;
}

export async function deleteToolAction(toolId: string) {
  await requireSession();
  const found = await deleteMcpServerTool(toolId);
  revalidatePath("/mcp-servers");
  return { found };
}
