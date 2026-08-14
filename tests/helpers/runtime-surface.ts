/**
 * In-process client over the DERIVED runtime surface — the canonical wire
 * shape a service channel serves (`runtimeToolResolver` over a ceiling,
 * deployment-default models, flat exposure). The channel-generation
 * counterpart of the old "create a knowledge template server + instance"
 * boilerplate: tool tests connect here so their golden wire shapes pin the
 * generation that survives the endpoint deletion.
 */
import {
  connectInProcessMcpClient,
  type ElicitationHandler,
  type PlaygroundMcpConnection,
} from "@/lib/mcp/tools/playground-mcp-client";
import type { ToolDeps } from "@/lib/mcp/server";
import type { ApiKeyCeiling } from "@/lib/auth/api-keys";
import { resolveDeploymentRuntimeModels, type RuntimeToolModels } from "@/lib/runtime/policy";
import { GRANT_CHAT_SERVER_ID, GRANT_CHAT_SLUG, runtimeToolResolver } from "@/lib/runtime/surface";

const FIXTURE_KEY_ID = "11111111-1111-1111-1111-111111111111";

export async function connectRuntimeSurface(opts: {
  /** Collection ceiling — `null` for unrestricted. */
  collectionIds: string[] | null;
  /** Capability ceiling — omit/null for every implicit bundle. */
  capabilities?: ApiKeyCeiling["capabilities"];
  toolDeps?: ToolDeps;
  sessionId?: string;
  onElicit?: ElicitationHandler;
  /** Tool-title / prompt locale; defaults to MCP_DEFAULT_LOCALE. */
  locale?: "sv" | "en";
}): Promise<PlaygroundMcpConnection> {
  const models = await resolveDeploymentRuntimeModels();
  return connectInProcessMcpClient({
    mcpServerId: GRANT_CHAT_SERVER_ID,
    ctx: {
      mcpServerId: GRANT_CHAT_SERVER_ID,
      mcpServerSlug: GRANT_CHAT_SLUG,
      publicBaseUrl: "http://localhost:3001",
      caller: null,
      ...(opts.locale ? { locale: opts.locale } : {}),
    },
    access: {
      apiKeyId: FIXTURE_KEY_ID,
      identity: null,
      keyCeiling: {
        collectionIds: opts.collectionIds,
        capabilities: opts.capabilities ?? null,
      },
    },
    resolveTools: runtimeToolResolver(models),
    exposureSettings: { modes: ["flat"], pinned: [] },
    toolDeps: opts.toolDeps,
    sessionId: opts.sessionId,
    onElicit: opts.onElicit,
  });
}

/**
 * Same as `connectRuntimeSurface` but with an EXPLICIT `RuntimeToolModels`
 * instead of the deployment defaults — for tests pinning a model-absence
 * behavior (e.g. "no groundedness model ⇒ the scorer never runs").
 */
export async function connectRuntimeSurfaceWithModels(
  opts: {
    collectionIds: string[] | null;
    capabilities?: ApiKeyCeiling["capabilities"];
    sessionId?: string;
    onElicit?: ElicitationHandler;
  },
  models: RuntimeToolModels,
  toolDeps?: ToolDeps,
): Promise<PlaygroundMcpConnection> {
  return connectInProcessMcpClient({
    mcpServerId: GRANT_CHAT_SERVER_ID,
    ctx: {
      mcpServerId: GRANT_CHAT_SERVER_ID,
      mcpServerSlug: GRANT_CHAT_SLUG,
      publicBaseUrl: "http://localhost:3001",
      caller: null,
    },
    access: {
      apiKeyId: FIXTURE_KEY_ID,
      identity: null,
      keyCeiling: {
        collectionIds: opts.collectionIds,
        capabilities: opts.capabilities ?? null,
      },
    },
    resolveTools: runtimeToolResolver(models),
    exposureSettings: { modes: ["flat"], pinned: [] },
    toolDeps,
    sessionId: opts.sessionId,
    onElicit: opts.onElicit,
  });
}
