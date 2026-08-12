/**
 * Resolve an `EvalArm` to the concrete tool config a *live* MCP request for
 * the same (grant, tool) would run — so an eval measures what an integration
 * actually gets, not a hypothetical retrieval config. Every arm drives the
 * grant's derived runtime surface (the same row-less build
 * `/mcp/runtime/{channelRef}` serves), reusing the live seams:
 *
 *   - `resolveApiKeyCeiling` — the grant's collection + capability ceiling
 *   - `resolveDeploymentRuntimeModels` — the models the gated tools run on
 *   - `toolKindAllowedByCapabilities` — capability gating
 *
 * Throws a clear, operator-facing error when the arm's tool isn't exposed or
 * the ceiling reaches no collections.
 */
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection } from "@/lib/db/schema";
import { loadConfig } from "@/lib/config";
import { loadApiKeyById, resolveApiKeyCeiling, type ApiKeyCeiling } from "@/lib/auth/api-keys";
import { toolKindAllowedByCapabilities } from "@/lib/mcp/tools/capabilities";
import { buildAssistantSteeringPrompt } from "@/lib/mcp/steering-prompt";
import { resolveCompletionModel } from "@/lib/llm/chat-model";
import { resolveOrgContext } from "@/lib/openwebui/defaults";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type {
  AnyResolvedArm,
  EvalArm,
  EvalToolKind,
  ResolvedArm,
  ResolvedAssistantArm,
} from "./types";
import { metricKindForTool } from "./types";

/** Default ranking / synthesis depth per tool when the arm omits `topK`. */
const DEFAULT_TOP_K: Record<Exclude<EvalToolKind, "assistant_chat">, number> = {
  search_knowledge: 10,
  deep_retrieve: 10,
  overview: 8,
  deep_research: 8,
};

/** Agentic-loop step cap when the arm omits `maxSteps` (the playground's MAX_STEPS). */
const DEFAULT_ASSISTANT_MAX_STEPS = 12;

/**
 * The embedding model shared by a set of collections (asserted single). An
 * eval arm deliberately keeps the single-model invariant even though live
 * search supports mixed-model collection sets: an eval set pins one model so
 * its scores stay comparable across runs.
 */
async function embeddingModelForCollections(collectionIds: string[]): Promise<string> {
  const rows = await db
    .select({ embeddingModelId: collection.embeddingModelId })
    .from(collection)
    .where(inArray(collection.id, collectionIds));
  const models = new Set(rows.map((r) => r.embeddingModelId));
  if (models.size !== 1) {
    throw new Error(`resolved collections must share one embedding model (found ${models.size})`);
  }
  return [...models][0]!;
}

export async function resolveArm(arm: EvalArm): Promise<AnyResolvedArm> {
  if (arm.tool === "assistant_chat") return resolveAssistantArm(arm);
  return resolveToolArm(arm);
}

/**
 * Resolve an `assistant_chat` arm: the simulated host's system prompt (the
 * grant's real steering prompt, or the arm's override) + the wire-name→kind
 * map for the grant's WHOLE virtual tool surface — everything its collection
 * ceiling reaches, the same `runtimeToolResolver` surface the public chat
 * endpoints run on. No endpoint: a provisioned integration holds the grant,
 * not one endpoint, so the simulation must see the grant's max access.
 */
async function resolveAssistantArm(arm: EvalArm): Promise<ResolvedAssistantArm> {
  const assistant = arm.assistant;
  if (!assistant) throw new Error("assistant_chat arm is missing its assistant config");
  if (arm.source.kind !== "grant") {
    throw new Error(
      "assistant_chat arms require a grant source (the steering prompt is per-grant)",
    );
  }

  const grant = await loadApiKeyById(arm.source.apiKeyId);
  if (!grant?.surfaces.includes("mcp")) {
    throw new Error("this grant's bearer is not valid on the MCP surface");
  }
  const ceiling = await resolveApiKeyCeiling(arm.source.apiKeyId);

  // Fail a bad model choice at resolve time, not mid-run.
  await resolveCompletionModel(assistant.hostCompletionModelId);

  const toolKindByName = await grantSurfaceToolKinds(ceiling, assistant.hostCompletionModelId);
  if (Object.keys(toolKindByName).length === 0) {
    throw new Error("this grant exposes no tools (no collections reachable)");
  }

  // Audit snapshot: the grant's collection scope (null ceiling = every collection).
  const collectionIds =
    ceiling.collectionIds ??
    (await db.select({ id: collection.id }).from(collection)).map((r) => r.id);

  // The system prompt under test: the operator's variant, or the grant's real
  // generated steering prompt — the same content provisioning splices into
  // OpenWebUI `params.system` / the Eneo assistant prompt, and that
  // `initialize` advertises as `instructions` (server.ts).
  const systemPrompt =
    assistant.steeringPromptOverride ??
    (await generatedSteeringPrompt(toolKindByName, assistant.exposure));

  return {
    tool: "assistant_chat",
    metricKind: "toolflow",
    apiKeyId: arm.source.apiKeyId,
    hostCompletionModelId: assistant.hostCompletionModelId,
    exposure: assistant.exposure,
    systemPrompt,
    maxSteps: assistant.maxSteps ?? DEFAULT_ASSISTANT_MAX_STEPS,
    toolKindByName,
    collectionIds,
  };
}

/**
 * The grant's virtual tool surface under its ceilings, as wire name → kind —
 * the same `runtimeToolResolver` build the runner connects to, so routing
 * metrics and the steering prompt describe exactly the tools the simulated
 * host will see. Synthesis tools run on the arm's host completion model.
 */
async function grantSurfaceToolKinds(
  ceiling: ApiKeyCeiling,
  hostCompletionModelId: string,
): Promise<Record<string, string>> {
  const { GRANT_CHAT_SERVER_ID, GRANT_CHAT_SLUG, runtimeToolResolver } =
    await import("@/lib/runtime/surface");
  const { runtimeToolModels } = await import("@/lib/runtime/policy");
  const ctx: ToolContext = {
    mcpServerId: GRANT_CHAT_SERVER_ID,
    mcpServerSlug: GRANT_CHAT_SLUG,
    publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
    caller: null,
    actor: null,
    supportsElicitation: false,
  };
  // The simulated host substitutes its own model and takes nothing else from
  // the deployment or the service: eval runs score groundedness through their
  // own metric family, not the per-call scorer, and reranking is an arm
  // parameter (`rerankOverride`) rather than a surface setting here.
  const resolver = runtimeToolResolver(
    runtimeToolModels({ completionModelId: hostCompletionModelId }),
  );
  const tools = await resolver(ctx, {}, { collectionCeiling: ceiling.collectionIds });
  const toolKindByName: Record<string, string> = {};
  for (const t of tools) {
    if (t.kind && toolKindAllowedByCapabilities(t.kind, ceiling.capabilities)) {
      toolKindByName[t.name] = t.kind;
    }
  }
  return toolKindByName;
}

/**
 * Resolve a direct tool arm against the grant's derived RUNTIME surface — the
 * same row-less build `/mcp/runtime/{channelRef}` serves for a published
 * service channel. Mirrors `runtimeToolDefs`: search over the whole ceiling,
 * synthesis tools on the deployment-default completion model, no per-endpoint
 * rerank binding (an explicit `rerankOverride` still applies).
 */
async function resolveRuntimeToolArm(arm: EvalArm, apiKeyId: string): Promise<ResolvedArm> {
  if (arm.tool === "assistant_chat")
    throw new Error("unreachable: assistant arm in resolveRuntimeToolArm");
  const grant = await loadApiKeyById(apiKeyId);
  if (!grant?.surfaces.includes("mcp")) {
    throw new Error("this grant's bearer is not valid on the MCP surface");
  }
  const ceiling = await resolveApiKeyCeiling(apiKeyId);
  if (!toolKindAllowedByCapabilities(arm.tool, ceiling.capabilities)) {
    throw new Error(`this grant does not expose the ${arm.tool} tool`);
  }

  const collectionIds =
    ceiling.collectionIds ??
    (await db.select({ id: collection.id }).from(collection)).map((r) => r.id);
  if (collectionIds.length === 0) {
    throw new Error("no collections are in scope for this arm (grant ceiling excludes them all)");
  }

  // Measure what a LIVE request for this grant would run. When the grant is a
  // service channel that means the service's runtime policy — an eval against a
  // service that pins its own models has to use them, or the numbers describe a
  // configuration nobody serves.
  const models = await runtimeModelsForGrant(arm.source.apiKeyId);
  if (arm.tool !== "search_knowledge" && !models.completionModelId) {
    throw new Error(
      `the runtime surface exposes no ${arm.tool} tool (its service's runtime policy resolves no completion model, and no deployment default is registered)`,
    );
  }

  const embeddingModelId = await embeddingModelForCollections(collectionIds);
  const p = arm.params ?? {};
  return {
    tool: arm.tool,
    metricKind: metricKindForTool(arm.tool),
    collectionIds,
    embeddingModelId,
    mode: p.mode ?? "broad",
    topK: p.topK ?? DEFAULT_TOP_K[arm.tool],
    types: p.types ?? null,
    tags: p.tags ?? null,
    formats: p.formats ?? null,
    tagCeiling: ceiling.knowledgeTags ?? null,
    maxHops: p.maxHops ?? 3,
    // The arm's `rerankOverride` is the A/B knob: an explicit value (including
    // null) wins, and an absent one falls back to what the surface really runs,
    // so an unparameterized arm measures production.
    rerankModelId: "rerankOverride" in p ? (p.rerankOverride ?? null) : models.rerankModelId,
    completionModelId: arm.tool === "search_knowledge" ? null : models.completionModelId,
  };
}

/**
 * The models a live request for this grant would run on: its service's resolved
 * runtime policy when the grant is a service channel, the deployment defaults
 * when it is standalone.
 */
async function runtimeModelsForGrant(apiKeyId: string) {
  const { findServiceForGrant } = await import("@/lib/services/store");
  const owner = await findServiceForGrant(apiKeyId);
  if (owner) {
    const { resolveServiceRuntimePolicy } = await import("@/lib/services/runtime-policy");
    return resolveServiceRuntimePolicy(owner.serviceId);
  }
  const { resolveDeploymentRuntimeModels } = await import("@/lib/runtime/policy");
  return resolveDeploymentRuntimeModels();
}

async function generatedSteeringPrompt(
  toolKindByName: Record<string, string>,
  exposure: "flat" | "discovery",
): Promise<string> {
  const org = await resolveOrgContext();
  return buildAssistantSteeringPrompt({
    toolKinds: Object.values(toolKindByName),
    exposureMode: exposure,
    orgName: org.organizationName || undefined,
  });
}

/**
 * The generated steering prompt an assistant arm would run under — surfaced to
 * the launch UI so the "custom variant" textarea prefills with the REAL
 * baseline instead of an empty box (the steering-prompt A/B workflow). The
 * host model only picks which synthesis tools materialize, not the wording,
 * so any registered completion model gives the same prompt — pass the arm's.
 */
export async function grantSteeringPromptForGrant(input: {
  apiKeyId: string;
  hostCompletionModelId: string;
  exposure: "flat" | "discovery";
}): Promise<string> {
  const ceiling = await resolveApiKeyCeiling(input.apiKeyId);
  const toolKindByName = await grantSurfaceToolKinds(ceiling, input.hostCompletionModelId);
  return generatedSteeringPrompt(toolKindByName, input.exposure);
}

async function resolveToolArm(arm: EvalArm): Promise<ResolvedArm> {
  if (arm.tool === "assistant_chat")
    throw new Error("unreachable: assistant arm in resolveToolArm");
  // Every direct tool arm drives the grant's derived runtime surface — the
  // template generation's per-endpoint configs are gone.
  return resolveRuntimeToolArm(arm, arm.source.apiKeyId);
}
