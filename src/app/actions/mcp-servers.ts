"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  McpServerCreateSchema,
  McpServerToolAddSchema,
  McpServerToolUpdateSchema,
  McpServerUpdateSchema,
} from "@/lib/schemas/mcp-server";
import {
  addToolCommand,
  createMcpServerCommand,
  deleteMcpServerCommand,
  deleteToolCommand,
  listMcpServersCommand,
  listToolsCommand,
  loadMcpServerCommand,
  updateMcpServerCommand,
  updateToolCommand,
} from "@/lib/commands/mcp-servers";
import { runBulk, type BulkResult } from "@/lib/commands/bulk";

export async function listMcpServersAction() {
  return listMcpServersCommand(await authzFromSession());
}

export async function loadMcpServerAction(slug: string) {
  return loadMcpServerCommand(await authzFromSession(), slug);
}

export async function createMcpServerAction(input: unknown) {
  const created = await createMcpServerCommand(
    await authzFromSession(),
    McpServerCreateSchema.parse(input),
  );
  revalidatePath("/mcp-servers");
  return created;
}

export async function updateMcpServerAction(slug: string, input: unknown) {
  const updated = await updateMcpServerCommand(
    await authzFromSession(),
    slug,
    McpServerUpdateSchema.parse(input),
  );
  revalidatePath("/mcp-servers");
  return updated;
}

export async function deleteMcpServerAction(slug: string) {
  const res = await deleteMcpServerCommand(await authzFromSession(), slug);
  revalidatePath("/mcp-servers");
  return res;
}

/** Bulk delete — fans out over `deleteMcpServerCommand`; system-server guards
 *  surface per-item in `failed`. Keyed by slug. */
export async function bulkDeleteMcpServersAction(slugs: string[]): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("manage", "McpServer");
  const result = await runBulk(slugs, (slug) => deleteMcpServerCommand(authz, slug));
  revalidatePath("/mcp-servers");
  return result;
}

export async function listToolsAction(mcpServerId: string) {
  return listToolsCommand(await authzFromSession(), mcpServerId);
}

export async function addToolAction(mcpServerId: string, input: unknown) {
  const row = await addToolCommand(
    await authzFromSession(),
    mcpServerId,
    McpServerToolAddSchema.parse(input),
  );
  revalidatePath("/mcp-servers");
  return row;
}

export async function updateToolAction(toolId: string, input: unknown) {
  const updated = await updateToolCommand(
    await authzFromSession(),
    toolId,
    McpServerToolUpdateSchema.parse(input),
  );
  revalidatePath("/mcp-servers");
  return updated;
}

export async function deleteToolAction(toolId: string) {
  const res = await deleteToolCommand(await authzFromSession(), toolId);
  revalidatePath("/mcp-servers");
  return res;
}
