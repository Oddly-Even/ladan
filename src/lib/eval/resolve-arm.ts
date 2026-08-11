/**
 * Resolve an `EvalArm` to the concrete tool config a *live* MCP request for the
 * same (grant/endpoint, tool) would run — so an eval measures what an integration
 * actually gets, not a hypothetical retrieval config. This reuses the live
 * request-resolution seams rather than reimplementing them:
 *
 *   - `resolveApiKeyCeiling` — the grant's collection + capability ceiling
 *   - `materializeServerToolConfigs` — the endpoint's materialized tool configs
 *   - `toolKindAllowedByCapabilities` — capability gating
 *
 * The collection-ceiling intersection mirrors `clampToolDefCollections` on the
 * live path: a grant can only ever narrow the endpoint's collections, never widen.
 * Throws a clear, operator-facing error when the arm's tool isn't exposed or no
 * collection survives the intersection.
 */
import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, mcpServer } from "@/lib/db/schema";
import { loadConfig } from "@/lib/config";
import { loadApiKeyById, resolveApiKeyCeiling, type ApiKeyCeiling } from "@/lib/auth/api-keys";
import {
  materializeServerToolConfigs,
  type MaterializedToolConfig,
} from "@/lib/mcp/templates/materialize";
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

/** Intersect an endpoint config's collections with the grant ceiling (null ⇒ no clamp). */
function clampCollections(configCollectionIds: string[], ceiling: string[] | null): string[] {
  if (ceiling === null) return configCollectionIds;
  const allowed = new Set(ceiling);
  return configCollectionIds.filter((id) => allowed.has(id));
}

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

type ToolFields = {
  collectionIds: string[];
  types?: readonly string[];
  /** Endpoint-config content-tag slice (the operator pin). */
  tags?: readonly string[];
  rerankModelId?: string;
  completionModelId?: string;
  maxHops?: number;
};

/** Pull the fields the eval needs off a materialized config for the chosen tool. */
function fieldsFor(mc: MaterializedToolConfig, tool: EvalToolKind): ToolFields | null {
  if (mc.kind !== tool) return null;
  switch (mc.kind) {
    case "search_knowledge":
      return {
        collectionIds: mc.config.collectionIds,
        types: mc.config.types,
        tags: mc.config.tags,
        rerankModelId: mc.config.rerankModelId,
      };
    case "deep_retrieve":
      return {
        collectionIds: mc.config.collectionIds,
        types: mc.config.types,
        tags: mc.config.tags,
        rerankModelId: mc.config.rerankModelId,
        completionModelId: mc.config.completionModelId,
        maxHops: mc.config.maxHops,
      };
    case "overview":
      return {
        collectionIds: mc.config.collectionIds,
        types: mc.config.types,
        tags: mc.config.tags,
        rerankModelId: mc.config.rerankModelId,
        completionModelId: mc.config.completionModelId,
      };
    case "deep_research":
      return {
        collectionIds: mc.config.collectionIds,
        types: mc.config.types,
        tags: mc.config.tags,
        completionModelId: mc.config.completionModelId,
      };
    default:
      return null;
  }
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
  const ctx: ToolContext = {
    mcpServerId: GRANT_CHAT_SERVER_ID,
    mcpServerSlug: GRANT_CHAT_SLUG,
    publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
    caller: null,
    actor: null,
    supportsElicitation: false,
  };
  const resolver = runtimeToolResolver({
    completionModelId: hostCompletionModelId,
    transcriptionModelId: null,
    // Eval runs score groundedness through their own metric family, not the
    // per-call scorer.
    groundednessModelId: null,
  });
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

  const { resolveDeploymentRuntimeModels } = await import("@/lib/runtime/policy");
  const models = await resolveDeploymentRuntimeModels();
  if (arm.tool !== "search_knowledge" && !models.completionModelId) {
    throw new Error(
      `the runtime surface exposes no ${arm.tool} tool (no default completion model is registered)`,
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
    rerankModelId: "rerankOverride" in p ? (p.rerankOverride ?? null) : null,
    completionModelId: arm.tool === "search_knowledge" ? null : models.completionModelId,
  };
}

/**
 * Compose the endpoint config's tag pin with the grant's knowledge-tag slice —
 * the same stricter-intersection rule as `stampToolDefTagCeiling`, so an eval
 * arm resolves exactly what the live wire would enforce.
 */
function resolveTagCeiling(
  configTags: readonly string[] | undefined,
  grantSlice: string[] | null,
): string[] | null {
  if (!configTags || configTags.length === 0) return grantSlice;
  if (!grantSlice) return [...configTags];
  const slice = new Set(grantSlice);
  return configTags.filter((k) => slice.has(k));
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
  // A grant source WITHOUT an endpoint drives its derived runtime surface (the
  // published service channel's row-less endpoint); with one it drives that
  // configured endpoint's tool config.
  const mcpServerId = arm.source.mcpServerId;
  if (!mcpServerId) {
    if (arm.source.kind !== "grant") {
      throw new Error("direct tool arms require an endpoint (mcpServerId) or a grant source");
    }
    return resolveRuntimeToolArm(arm, arm.source.apiKeyId);
  }
  const [server] = await db.select().from(mcpServer).where(eq(mcpServer.id, mcpServerId)).limit(1);
  if (!server) throw new Error(`endpoint ${mcpServerId} not found`);

  // Ceiling: a grant narrows; a raw endpoint is the unclamped universe.
  let ceiling: ApiKeyCeiling = { collectionIds: null, capabilities: null };
  if (arm.source.kind === "grant") {
    const grant = await loadApiKeyById(arm.source.apiKeyId);
    if (!grant?.surfaces.includes("mcp")) {
      throw new Error("this grant's bearer is not valid on the MCP surface");
    }
    ceiling = await resolveApiKeyCeiling(arm.source.apiKeyId);
  }

  // Capability gate — you can only eval a tool the grant actually exposes.
  if (!toolKindAllowedByCapabilities(arm.tool, ceiling.capabilities)) {
    throw new Error(`this grant does not expose the ${arm.tool} tool`);
  }

  // Endpoint's materialized configs (same as the live MCP surface advertises).
  const configs = await materializeServerToolConfigs({
    id: server.id,
    templateId: server.templateId,
    parameterValues: server.parameterValues ?? {},
    toolOverrides: server.toolOverrides ?? null,
  });

  const fields = configs.map((c) => fieldsFor(c, arm.tool)).find((f) => f !== null);
  if (!fields) throw new Error(`this endpoint does not expose the ${arm.tool} tool`);

  const collectionIds = clampCollections(fields.collectionIds, ceiling.collectionIds);
  if (collectionIds.length === 0) {
    throw new Error("no collections are in scope for this arm (grant ceiling excludes them all)");
  }

  const embeddingModelId = await embeddingModelForCollections(collectionIds);

  const metricKind = metricKindForTool(arm.tool);
  const p = arm.params ?? {};
  // rerankOverride: present (incl. null) ⇒ override; absent ⇒ inherit endpoint binding.
  const rerankModelId =
    "rerankOverride" in p ? (p.rerankOverride ?? null) : (fields.rerankModelId ?? null);

  return {
    tool: arm.tool,
    metricKind,
    collectionIds,
    embeddingModelId,
    mode: p.mode ?? "broad",
    topK: p.topK ?? DEFAULT_TOP_K[arm.tool],
    types: p.types ?? (fields.types as ResolvedArm["types"]) ?? null,
    tags: p.tags ?? null,
    formats: p.formats ?? null,
    tagCeiling: resolveTagCeiling(fields.tags, ceiling.knowledgeTags ?? null),
    maxHops: p.maxHops ?? fields.maxHops ?? 3,
    rerankModelId,
    completionModelId: fields.completionModelId ?? null,
  };
}
