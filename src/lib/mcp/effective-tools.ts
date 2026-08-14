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

/** One tool a grant's bearer would actually see on the wire. */
export type EffectiveTool = { name: string; kind: string; description: string };

/**
 * The tools a grant's bearer would actually see — the derived runtime surface,
 * capability-filtered. Resolved against the SERVICE's runtime policy when the
 * grant is a service channel, so this answer cannot disagree with what
 * `/mcp/runtime/{ref}` serves: a service that disables its completion model
 * has no synthesis tools here either.
 */
export async function effectiveToolsForApiKey(apiKeyId: string): Promise<EffectiveTool[]> {
  const grant = await loadApiKeyWithScope(apiKeyId);
  if (!grant) return [];
  const ceiling = await resolveApiKeyCeiling(apiKeyId);

  const { findChannelForGrant } = await import("@/lib/runtime/resolve");
  const channel = await findChannelForGrant(apiKeyId);
  const models = channel
    ? await (
        await import("@/lib/services/runtime-policy")
      ).resolveServiceRuntimePolicy(channel.serviceId)
    : await resolveDeploymentRuntimeModels();

  const runtimeTools = await runtimeToolResolver(models)(
    runtimeCtx(),
    {},
    { collectionCeiling: ceiling.collectionIds },
  );
  return runtimeTools
    .filter((t) => t.kind && toolKindAllowedByCapabilities(t.kind, ceiling.capabilities))
    .map((t) => ({ name: t.name, kind: t.kind!, description: t.description }));
}

/** The same answer as a kind set, for the recipe/provisioning gates. */
export async function effectiveToolKindsForApiKey(apiKeyId: string): Promise<Set<string>> {
  return new Set((await effectiveToolsForApiKey(apiKeyId)).map((t) => t.kind));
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
