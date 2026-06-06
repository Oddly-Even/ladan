/**
 * Dev-stage migration to the universal-endpoint model (Access-first Stage 2.5).
 * Ensures a universal endpoint per embedding model that has collections, then
 * retires every template server the universal endpoint **subsumes** — re-pointing
 * any restricted api_key grants at the universal endpoint(s) for the same
 * embedding model before deleting the legacy row.
 *
 * Two subsumed categories:
 *   - **collection-keyed** (`knowledge` / `feeds` / `open-eplatform`): their
 *     `search_*` tools are exposed by the universal endpoint over the model's
 *     collections. Repoint key = the server's collection slug(s) → model.
 *   - **model-keyed** (`file-workbench` / `audio-transcription`): the file/audio
 *     workbench tools are exposed by the universal endpoint (gated per-grant by
 *     the `file_workbench` capability), keyed on the server's
 *     `parameterValues.embedding_model_id`. The endpoint is ensured for that
 *     model even when it has no collections.
 *
 * The re-point is the data-correctness-sensitive step: a grant that could reach
 * a retired server must keep reaching the same surface through the universal
 * endpoint. `api_key_collection` ceilings are untouched and do the real
 * narrowing.
 *
 * Kept untouched: `management` + `grounding` (becoming code-managed virtual
 * endpoints, not DB rows), `openwebui-models` (per-connection integration), the
 * universal endpoints themselves, and any hand-built freeform server. Idempotent.
 *
 * Run once per deployment after `bun run db:migrate`:
 *   bun run scripts/migrate-universal-endpoints.ts
 */
import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { apiKeyMcpServer, collection, mcpServer } from "@/lib/db/schema";
import { ensureUniversalEndpointForEmbeddingModel } from "@/lib/mcp/provisioning";
import { logger } from "@/lib/logger";

/** Per-collection template ids the universal endpoint subsumes (repoint by collection→model). */
const COLLECTION_SUBSUMED = ["knowledge", "feeds", "open-eplatform"] as const;
/** File/audio template ids the universal endpoint subsumes (repoint by `embedding_model_id`). */
const MODEL_SUBSUMED = ["file-workbench", "audio-transcription"] as const;
const ALL_SUBSUMED = [...COLLECTION_SUBSUMED, ...MODEL_SUBSUMED];

type LegacyServerRow = {
  id: string;
  slug: string;
  templateId: string | null;
  parameterValues: Record<string, unknown> | null;
};

/** Collection slugs a per-collection server searched, from its params. */
function collectionSlugsForLegacyServer(srv: LegacyServerRow): string[] {
  const pv = srv.parameterValues ?? {};
  if (srv.templateId === "knowledge") {
    return Array.isArray(pv.collections)
      ? pv.collections.filter((s): s is string => typeof s === "string")
      : [];
  }
  // feeds / open-eplatform: a single `collection` slug param.
  return typeof pv.collection === "string" ? [pv.collection] : [];
}

export type MigrateUniversalResult = {
  ensuredEndpoints: number;
  retiredServers: number;
  repointedGrants: number;
};

export async function migrateToUniversalEndpoints(): Promise<MigrateUniversalResult> {
  // Memoized ensure: one universal endpoint per embedding model (created on
  // demand, so a model reached only by a file-workbench server still gets one).
  const universalByModel = new Map<string, string>();
  async function ensureUniversal(embeddingModelId: string): Promise<string> {
    const cached = universalByModel.get(embeddingModelId);
    if (cached) return cached;
    const ep = await ensureUniversalEndpointForEmbeddingModel(embeddingModelId, "api_key");
    universalByModel.set(embeddingModelId, ep.id);
    return ep.id;
  }

  // 1. Ensure a universal endpoint per embedding model that has collections.
  const modelRows = await db
    .selectDistinct({ embeddingModelId: collection.embeddingModelId })
    .from(collection);
  for (const { embeddingModelId } of modelRows) await ensureUniversal(embeddingModelId);
  logger.info({ models: modelRows.length }, "ensured universal endpoints");

  // collection slug → embedding model, to resolve a per-collection server's model.
  const collRows = await db
    .select({ slug: collection.slug, embeddingModelId: collection.embeddingModelId })
    .from(collection);
  const modelBySlug = new Map(collRows.map((c) => [c.slug, c.embeddingModelId]));

  // 2. Retire subsumed template servers (collection- and model-keyed alike).
  const legacy = (await db
    .select({
      id: mcpServer.id,
      slug: mcpServer.slug,
      templateId: mcpServer.templateId,
      parameterValues: mcpServer.parameterValues,
    })
    .from(mcpServer)
    .where(inArray(mcpServer.templateId, ALL_SUBSUMED))) as LegacyServerRow[];

  // The embedding model ids whose universal endpoint a retired server maps to.
  function modelIdsForServer(srv: LegacyServerRow): string[] {
    if (srv.templateId && (MODEL_SUBSUMED as readonly string[]).includes(srv.templateId)) {
      const modelId = (srv.parameterValues ?? {}).embedding_model_id;
      return typeof modelId === "string" ? [modelId] : [];
    }
    // collection-keyed: each collection's model.
    const ids = new Set<string>();
    for (const slug of collectionSlugsForLegacyServer(srv)) {
      const modelId = modelBySlug.get(slug);
      if (modelId) ids.add(modelId);
    }
    return [...ids];
  }

  let repointedGrants = 0;
  for (const srv of legacy) {
    const universalIds = new Set<string>();
    for (const modelId of modelIdsForServer(srv)) universalIds.add(await ensureUniversal(modelId));

    // Re-point restricted grants BEFORE deleting (delete cascades the old rows).
    const grants = await db
      .select({ apiKeyId: apiKeyMcpServer.apiKeyId })
      .from(apiKeyMcpServer)
      .where(eq(apiKeyMcpServer.mcpServerId, srv.id));
    for (const g of grants) {
      for (const universalId of universalIds) {
        await db
          .insert(apiKeyMcpServer)
          .values({ apiKeyId: g.apiKeyId, mcpServerId: universalId })
          .onConflictDoNothing();
        repointedGrants += 1;
      }
    }

    await db.delete(mcpServer).where(eq(mcpServer.id, srv.id));
    logger.info(
      {
        slug: srv.slug,
        template: srv.templateId,
        grants: grants.length,
        universals: universalIds.size,
      },
      "retired subsumed template server",
    );
  }

  const result: MigrateUniversalResult = {
    ensuredEndpoints: universalByModel.size,
    retiredServers: legacy.length,
    repointedGrants,
  };
  logger.info(result, "universal-endpoint migration done");
  return result;
}
