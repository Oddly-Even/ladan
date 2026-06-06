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
  deleteToolCommand,
  listMcpServersCommand,
  listToolsCommand,
  loadMcpServerCommand,
  updateToolCommand,
} from "@/lib/commands/mcp-servers";
import { stageWorkingDraftCommand } from "@/lib/commands/config-versions";
import { removeMcpServer, updateMcpServerInSpec } from "@/lib/config-engine/transforms";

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

// Edits stage into the working draft (config is the sole writer); nothing takes
// effect until the draft is promoted. revalidate the layout so the banner shows.
export async function updateMcpServerAction(slug: string, input: unknown) {
  const patch = McpServerUpdateSchema.parse(input);
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    updateMcpServerInSpec(spec, slug, patch),
  );
  revalidatePath("/", "layout");
  return res;
}

export async function deleteMcpServerAction(slug: string) {
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    removeMcpServer(spec, slug),
  );
  revalidatePath("/", "layout");
  return res;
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
