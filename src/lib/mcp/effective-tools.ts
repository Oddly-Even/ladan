/**
 * Effective tool KINDS for a grant / the deployment — the gate the recipe
 * projectors use to decide which recipes to expose, mirroring the per-grant tool
 * list `server.ts` registers (materialize + collection clamp + capability
 * filter). Kinds are locale-independent, so this is plain (no locale / authz);
 * the richer per-endpoint view stays in `apiKeyEffectiveToolsAction`.
 */
import { loadConfig } from "@/lib/config";
import { loadApiKeyWithScope, resolveApiKeyCeiling } from "@/lib/auth/api-keys";
import { isSystemEndpoint, listMcpServers } from "./mcp-servers";
import { toolsForMcpServer } from "./tool-registry";
import { toolKindAllowedByCapabilities } from "./tools/capabilities";
import type { ToolContext } from "./templates/types";
import { resolveDeploymentRuntimeModels } from "@/lib/runtime/policy";
import { GRANT_CHAT_SERVER_ID, GRANT_CHAT_SLUG, runtimeToolResolver } from "@/lib/runtime/surface";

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
 * The tool kinds a grant's bearer would actually see. The PRIMARY source is
 * the derived runtime surface (what a service channel's endpoint — or the
 * grant-chat arm — serves for this grant's ceiling): grant-derived, so it
 * exists even on a deployment with zero configured endpoint rows. The legacy
 * union across reachable `api_key`-mode endpoint rows is kept alongside until
 * that generation is removed — a bearer really does still authorize there.
 */
export async function effectiveToolKindsForApiKey(apiKeyId: string): Promise<Set<string>> {
  const grant = await loadApiKeyWithScope(apiKeyId);
  if (!grant) return new Set();
  const ceiling = await resolveApiKeyCeiling(apiKeyId);
  const kinds = new Set<string>();

  // Runtime surface — the canonical, grant-derived tool set.
  const models = await resolveDeploymentRuntimeModels();
  const resolver = runtimeToolResolver(models);
  const runtimeCtx: ToolContext = {
    mcpServerId: GRANT_CHAT_SERVER_ID,
    mcpServerSlug: GRANT_CHAT_SLUG,
    publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
    caller: null,
    actor: null,
    supportsElicitation: false,
  };
  const runtimeTools = await resolver(runtimeCtx, {}, { collectionCeiling: ceiling.collectionIds });
  for (const t of runtimeTools) {
    if (t.kind && toolKindAllowedByCapabilities(t.kind, ceiling.capabilities)) kinds.add(t.kind);
  }

  // Legacy endpoint rows (transition only — dies with the template generation).
  const reachable = (await listMcpServers()).filter(
    (s) => s.authMode === "api_key" && !isSystemEndpoint(s),
  );
  for (const server of reachable) {
    const tools = await toolsForMcpServer(
      server.id,
      ctxFor(server),
      {},
      { collectionCeiling: ceiling.collectionIds },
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
