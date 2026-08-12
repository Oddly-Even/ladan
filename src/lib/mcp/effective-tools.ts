/**
 * Effective tool KINDS for a grant / the deployment — the gate the recipe
 * projectors use to decide which recipes to expose, mirroring the per-grant
 * tool list the runtime surface registers (derive + capability filter). Kinds
 * are locale-independent, so this is plain (no locale / authz).
 */
import { loadConfig } from "@/lib/config";
import { loadApiKeyWithScope, resolveApiKeyCeiling } from "@/lib/auth/api-keys";
import { toolKindAllowedByCapabilities } from "./tools/capabilities";
import type { ToolContext } from "./templates/types";
import { resolveDeploymentRuntimeModels } from "@/lib/runtime/policy";
import { GRANT_CHAT_SERVER_ID, GRANT_CHAT_SLUG, runtimeToolResolver } from "@/lib/runtime/surface";

function runtimeCtx(): ToolContext {
  return {
    mcpServerId: GRANT_CHAT_SERVER_ID,
    mcpServerSlug: GRANT_CHAT_SLUG,
    publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
    caller: null,
    actor: null,
    supportsElicitation: false,
  };
}

/**
 * The tool kinds a grant's bearer would actually see — the derived runtime
 * surface (what a service channel's endpoint or the grant-chat arm serves for
 * this grant's ceiling), capability-filtered.
 */
export async function effectiveToolKindsForApiKey(apiKeyId: string): Promise<Set<string>> {
  const grant = await loadApiKeyWithScope(apiKeyId);
  if (!grant) return new Set();
  const ceiling = await resolveApiKeyCeiling(apiKeyId);
  const kinds = new Set<string>();

  const models = await resolveDeploymentRuntimeModels();
  const resolver = runtimeToolResolver(models);
  const runtimeTools = await resolver(
    runtimeCtx(),
    {},
    { collectionCeiling: ceiling.collectionIds },
  );
  for (const t of runtimeTools) {
    if (t.kind && toolKindAllowedByCapabilities(t.kind, ceiling.capabilities)) kinds.add(t.kind);
  }
  return kinds;
}

/**
 * Every tool kind the deployment's runtime surface exposes over an
 * unrestricted ceiling. Used to gate the manual, connection-wide OpenWebUI
 * provisioning ops — "provision the recipes whose tools this deployment has,"
 * vs the pairing flow's precise per-key gate.
 */
export async function allApiKeyServerToolKinds(): Promise<Set<string>> {
  const models = await resolveDeploymentRuntimeModels();
  const resolver = runtimeToolResolver(models);
  const tools = await resolver(runtimeCtx(), {}, { collectionCeiling: null });
  const kinds = new Set<string>();
  for (const t of tools) if (t.kind) kinds.add(t.kind);
  return kinds;
}
