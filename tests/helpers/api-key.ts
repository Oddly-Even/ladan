/**
 * Test helpers for the `api_key` system. Grants carry no server axis — any
 * mcp-surface key authorizes on any `api_key`-mode endpoint — so the helpers
 * just mint mcp-surface bearers, optionally with a capability ceiling
 * (explicit-only capabilities like `management` must be granted literally).
 */
import { createApiKey } from "@/lib/auth/api-keys";
import type { Capability } from "@/lib/mcp/tools/capabilities";

export async function mintApiKeyForServer(
  mcpServerId: string,
  name = `Test key ${mcpServerId.slice(0, 8)}`,
  opts?: { capabilities?: Capability[] },
): Promise<string> {
  const created = await createApiKey({
    name,
    surfaces: ["mcp"],
    capabilities: opts?.capabilities,
  });
  return created.cleartext;
}

export async function mintGlobalApiKey(name = "Test global key"): Promise<string> {
  const created = await createApiKey({ name });
  return created.cleartext;
}
