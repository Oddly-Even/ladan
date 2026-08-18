/**
 * Test helper: mint a real `workspace` row the way `resolveWorkspace` would,
 * bound to a transport session id — so a file seeded with this workspace id
 * is visible to tools called with that `Mcp-Session-Id` (origin-session
 * continuity), or via an explicit `workspace_id` argument.
 */
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db/client";
import { workspace } from "@/lib/db/schema";

export async function mintTestWorkspace(opts: {
  mcpServerId: string;
  originMcpSessionId?: string;
  principalKey?: string;
  apiKeyId?: string;
  /** Defaults to +24 h. Pass a past date to test expiry. */
  expiresAt?: Date;
}): Promise<string> {
  const id = `ws_${randomUUID()}`;
  await db.insert(workspace).values({
    id,
    mcpServerId: opts.mcpServerId,
    originMcpSessionId: opts.originMcpSessionId ?? null,
    principalKey: opts.principalKey ?? null,
    apiKeyId: opts.apiKeyId ?? null,
    expiresAt: opts.expiresAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000),
  });
  return id;
}
