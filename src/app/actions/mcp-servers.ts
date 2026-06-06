"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import { McpServerUpdateSchema } from "@/lib/schemas/mcp-server";
import { stageWorkingDraftCommand } from "@/lib/commands/config-versions";
import { removeMcpServer, updateMcpServerInSpec } from "@/lib/config-engine/transforms";

// MCP servers are a read-only "Endpoints" registry in the UI: the list/detail
// pages load through the page loaders + management commands, and the only
// operator mutations are editing an existing server's name/description/auth and
// deleting it. Both stage into the working draft (config is the sole writer) —
// nothing takes effect until the draft is promoted. Creating servers and
// managing freeform tools is done through the config document, not the web UI.

// Edits stage into the working draft; revalidate the layout so the banner shows.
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
