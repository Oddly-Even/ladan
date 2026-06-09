/**
 * Test helpers for the `api_key` system. Pattern: most integration tests
 * want a bearer that authorizes calls to a specific MCP server. This
 * helper mints a restricted-scope `api_key` row for that server and
 * returns the cleartext.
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
    scopeKind: "restricted",
    mcpServerIds: [mcpServerId],
    capabilities: opts?.capabilities,
  });
  return created.cleartext;
}

export async function mintGlobalApiKey(name = "Test global key"): Promise<string> {
  const created = await createApiKey({ name, scopeKind: "all" });
  return created.cleartext;
}
