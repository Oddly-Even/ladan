/**
 * Effective tool KINDS for a grant / the deployment — the gate the recipe
 * projectors use to decide which recipes to expose, mirroring the per-grant tool
 * list `server.ts` registers (materialize + collection clamp + capability
 * filter). Kinds are locale-independent, so this is plain (no locale / authz);
 * the richer per-endpoint view stays in `apiKeyEffectiveToolsAction`.
 */
import { loadConfig } from "@/lib/config";
import {
  loadApiKeyModelOverrides,
  loadApiKeyWithScope,
  resolveApiKeyCeiling,
} from "@/lib/auth/api-keys";
import { isSystemEndpoint, listMcpServers } from "./mcp-servers";
import { toolsForMcpServer } from "./tool-registry";
import { toolKindAllowedByCapabilities } from "./tools/capabilities";
import type { ToolContext } from "./templates/types";

function ctxFor(server: { id: string; slug: string }): ToolContext {
  return {
    mcpServerId: server.id,
    mcpServerSlug: server.slug,
    publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
    caller: null,
    actor: null,
    supportsElicitation: false,
  };
}

/**
 * The tool kinds a grant's bearer would actually see — the union across the
 * `api_key`-mode endpoints it reaches (system endpoints excluded), each clamped
 * to the grant's collection ceiling and filtered by its capability ceiling.
 */
export async function effectiveToolKindsForApiKey(apiKeyId: string): Promise<Set<string>> {
  const grant = await loadApiKeyWithScope(apiKeyId);
  if (!grant) return new Set();
  const [ceiling, modelOverrides] = await Promise.all([
    resolveApiKeyCeiling(apiKeyId),
    loadApiKeyModelOverrides(apiKeyId),
  ]);
  const reachable = (await listMcpServers()).filter(
    (s) => s.authMode === "api_key" && !isSystemEndpoint(s),
  );

  const kinds = new Set<string>();
  for (const server of reachable) {
    const tools = await toolsForMcpServer(
      server.id,
      ctxFor(server),
      {},
      {
        collectionCeiling: ceiling.collectionIds,
        modelOverrides,
      },
    );
    for (const t of tools) {
      if (t.kind && toolKindAllowedByCapabilities(t.kind, ceiling.capabilities)) kinds.add(t.kind);
    }
  }
  return kinds;
}

/**
 * Every tool kind exposed by ANY `api_key`-mode endpoint in the deployment
 * (system endpoints excluded, no ceiling). Used to gate the manual, connection-
 * wide OpenWebUI provisioning ops — "provision the recipes whose tools this
 * deployment has," vs the pairing flow's precise per-key gate.
 */
export async function allApiKeyServerToolKinds(): Promise<Set<string>> {
  const servers = (await listMcpServers()).filter(
    (s) => s.authMode === "api_key" && !isSystemEndpoint(s),
  );
  const kinds = new Set<string>();
  for (const server of servers) {
    const tools = await toolsForMcpServer(server.id, ctxFor(server), {}, {});
    for (const t of tools) if (t.kind) kinds.add(t.kind);
  }
  return kinds;
}
