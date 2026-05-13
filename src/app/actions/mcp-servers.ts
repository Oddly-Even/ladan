"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth/session";
import { McpServerCreateSchema, McpServerToolAddSchema } from "@/lib/schemas/mcp-server";
import {
  addToolToMcpServer,
  createMcpServer,
  deleteMcpServerBySlug,
  deleteMcpServerTool,
  listMcpServers,
  listToolsForMcpServer,
  loadMcpServerBySlug,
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

export async function deleteToolAction(toolId: string) {
  await requireSession();
  const found = await deleteMcpServerTool(toolId);
  revalidatePath("/mcp-servers");
  return { found };
}
