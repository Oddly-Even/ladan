"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import { McpServerUpdateSchema } from "@/lib/schemas/mcp-server";
import { DcatEndpointConfigSchema } from "@/lib/schemas/dcat";
import {
  deleteMcpServerCommand,
  listMcpServersCommand,
  loadMcpServerCommand,
  setMcpServerDcatCommand,
  updateMcpServerCommand,
} from "@/lib/commands/mcp-servers";
import { runBulk, type BulkResult } from "@/lib/commands/bulk";

export async function listMcpServersAction() {
  return listMcpServersCommand(await authzFromSession());
}

export async function loadMcpServerAction(slug: string) {
  return loadMcpServerCommand(await authzFromSession(), slug);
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

export async function setMcpServerDcatAction(slug: string, config: unknown | null) {
  const updated = await setMcpServerDcatCommand(
    await authzFromSession(),
    slug,
    config === null ? null : DcatEndpointConfigSchema.parse(config),
  );
  revalidatePath("/mcp-servers");
  return updated;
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
