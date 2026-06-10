/**
 * Resolve an `EvalArm` to the concrete tool config a *live* MCP request for the
 * same (grant/endpoint, tool) would run — so an eval measures what an integration
 * actually gets, not a hypothetical retrieval config. This reuses the live
 * request-resolution seams rather than reimplementing them:
 *
 *   - `resolveApiKeyCeiling` — the grant's collection + capability ceiling
 *   - `materializeServerToolConfigs` / `materializeUniversalServerToolConfigs` —
 *     the endpoint's materialized tool configs (template or universal)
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
import { loadApiKeyById, resolveApiKeyCeiling, type ApiKeyCeiling } from "@/lib/auth/api-keys";
import {
  materializeServerToolConfigs,
  type MaterializedToolConfig,
} from "@/lib/mcp/templates/materialize";
import { materializeUniversalServerToolConfigs } from "@/lib/mcp/templates/universal";
import { toolKindAllowedByCapabilities } from "@/lib/mcp/tools/capabilities";
import type { EvalArm, EvalToolKind, ResolvedArm } from "./types";
import { metricKindForTool } from "./types";

/** Default ranking / synthesis depth per tool when the arm omits `topK`. */
const DEFAULT_TOP_K: Record<EvalToolKind, number> = {
  search_knowledge: 10,
  deep_retrieve: 10,
  overview: 8,
  deep_research: 8,
};

/** Intersect an endpoint config's collections with the grant ceiling (null ⇒ no clamp). */
function clampCollections(configCollectionIds: string[], ceiling: string[] | null): string[] {
  if (ceiling === null) return configCollectionIds;
  const allowed = new Set(ceiling);
  return configCollectionIds.filter((id) => allowed.has(id));
}

/** The embedding model shared by a set of collections (asserted single). */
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
        rerankModelId: mc.config.rerankModelId,
      };
    case "deep_retrieve":
      return {
        collectionIds: mc.config.collectionIds,
        types: mc.config.types,
        rerankModelId: mc.config.rerankModelId,
        completionModelId: mc.config.completionModelId,
        maxHops: mc.config.maxHops,
      };
    case "overview":
      return {
        collectionIds: mc.config.collectionIds,
        types: mc.config.types,
        rerankModelId: mc.config.rerankModelId,
        completionModelId: mc.config.completionModelId,
      };
    case "deep_research":
      return {
        collectionIds: mc.config.collectionIds,
        types: mc.config.types,
        completionModelId: mc.config.completionModelId,
      };
    default:
      return null;
  }
}

export async function resolveArm(arm: EvalArm): Promise<ResolvedArm> {
  const [server] = await db
    .select()
    .from(mcpServer)
    .where(eq(mcpServer.id, arm.source.mcpServerId))
    .limit(1);
  if (!server) throw new Error(`endpoint ${arm.source.mcpServerId} not found`);

  // Ceiling: a grant narrows; a raw endpoint is the unclamped universe.
  let ceiling: ApiKeyCeiling = { collectionIds: null, capabilities: null, toolExposure: "flat" };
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
  const configs =
    server.kind === "universal" && server.embeddingModelId
      ? await materializeUniversalServerToolConfigs(server.embeddingModelId)
      : await materializeServerToolConfigs({
          id: server.id,
          templateId: server.templateId ?? "",
          parameterValues: server.parameterValues ?? {},
          toolOverrides: server.toolOverrides ?? null,
        });

  const fields = configs.map((c) => fieldsFor(c, arm.tool)).find((f) => f !== null);
  if (!fields) throw new Error(`this endpoint does not expose the ${arm.tool} tool`);

  const collectionIds = clampCollections(fields.collectionIds, ceiling.collectionIds);
  if (collectionIds.length === 0) {
    throw new Error("no collections are in scope for this arm (grant ceiling excludes them all)");
  }

  const embeddingModelId =
    server.kind === "universal" && server.embeddingModelId
      ? server.embeddingModelId
      : await embeddingModelForCollections(collectionIds);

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
    maxHops: p.maxHops ?? fields.maxHops ?? 3,
    rerankModelId,
    completionModelId: fields.completionModelId ?? null,
  };
}
