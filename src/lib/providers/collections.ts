/**
 * Service layer for `collection` rows. A Collection is a logical grouping of
 * CrawlSources with a pinned embedding model. Each Collection has a 1:1
 * paired `knowledge` MCP server (minted in the same transaction as the
 * collection insert) addressable at `/mcp/{collection.slug}`. The pairing is
 * by slug — there is no FK from `mcp_server` to `collection`. See
 * `src/lib/mcp/provisioning.ts`.
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  collection,
  collectionEmbeddingModel,
  collectionSource,
  crawlRun,
  crawlSource,
  embeddingModel,
  resourceTag,
  uploadedFile,
} from "@/lib/db/schema";
import { dropDerivedTablesForCollection } from "@/lib/db/chunk-embedding-tables";
import { type Executor, ensureUniversalEndpointForEmbeddingModel } from "@/lib/mcp/provisioning";
import { groupTagsByResourceId, listResourceTags, type ResourceTagRow } from "@/lib/resource-tags";
import { getActiveConfigRegistry } from "@/lib/config-engine/active-registry";
import { defaultEmbeddingModelFromRegistry } from "@/lib/config-engine/registry-lookups";
import type { McpServerAuthInput, McpServerPublic } from "@/lib/mcp/mcp-servers";
import type { CollectionRow } from "./types";

export type CreateCollectionInput = {
  slug: string;
  name: string;
  /**
   * Optional. When omitted, the service resolves the row flagged
   * `is_default = true` on `embedding_model`. Throws if neither is set —
   * operators get a clear "no embedding model selected and no default
   * configured" error instead of a silent FK failure.
   */
  embeddingModelId?: string;
};

export type CollectionPublic = CollectionRow;

/**
 * Resolve `embeddingModelId` from the input, falling back to the
 * deployment-wide default when absent. Throws a clear error if neither is
 * available. Read inside an active transaction so the default lookup sees
 * the same snapshot as the subsequent insert.
 */
async function resolveEmbeddingModelId(
  executor: Executor,
  explicit: string | undefined,
): Promise<string> {
  if (explicit !== undefined) {
    const [model] = await executor
      .select({ id: embeddingModel.id })
      .from(embeddingModel)
      .where(eq(embeddingModel.id, explicit))
      .limit(1);
    if (!model) throw new Error(`embedding_model ${explicit} not found`);
    return model.id;
  }
  // The default model is selected by the active document (registry); falls back
  // to the projected `is_default` flag when no active version exists.
  const defaultModel = await defaultEmbeddingModelFromRegistry();
  if (!defaultModel) {
    throw new Error(
      "embeddingModelId omitted and no default embedding model configured — set a default at /providers or pass embeddingModelId explicitly",
    );
  }
  return defaultModel.embeddingModelId;
}

/**
 * Record the collection's active embedding model in the membership set. The
 * reconcile worker keeps a `ce_*` table only while its model is a member, so
 * every collection must carry exactly one `active` row mirroring its pinned
 * model — the embedding-model migration engine adds `building`/`retained` rows
 * around it. Called inside the same executor as the collection insert.
 */
async function insertActiveMembership(
  executor: Executor,
  collectionId: string,
  embeddingModelId: string,
): Promise<void> {
  await executor
    .insert(collectionEmbeddingModel)
    .values({ collectionId, embeddingModelId, role: "active" });
}

export async function createCollection(input: CreateCollectionInput): Promise<CollectionPublic> {
  return db.transaction(async (tx) => {
    const embeddingModelId = await resolveEmbeddingModelId(tx, input.embeddingModelId);
    const [row] = await tx
      .insert(collection)
      .values({ ...input, embeddingModelId })
      .returning();
    if (!row) throw new Error("insert returned no row");
    await insertActiveMembership(tx, row.id, embeddingModelId);
    return row;
  });
}

export type CollectionWithPairedMcp = {
  collection: CollectionPublic;
  mcpServer: McpServerPublic;
};

export type CollectionMcpExposureInput =
  | { enabled: false }
  | {
      enabled: true;
      slug?: string;
      name?: string;
      auth?: McpServerAuthInput;
    };

export type CollectionWithOptionalMcp = {
  collection: CollectionPublic;
  mcpServer: McpServerPublic | null;
};

/**
 * Atomic create: collection row + the **universal MCP endpoint** for its
 * embedding model. Used by `POST /api/collections`. The collection joins the
 * endpoint implicitly by sharing the model — `ensureUniversalEndpointForEmbeddingModel`
 * is an idempotent upsert (one endpoint per model × auth-mode), so a new
 * collection on an already-served model reuses the existing endpoint. The
 * endpoint is `api_key`-mode with no inline secret; operators grant access from
 * `/api-keys`. `embeddingModelId` is optional — defaults to the row flagged
 * `is_default = true` when absent. NOTE: a universal endpoint exposes *every*
 * collection of its model, so collections sharing a model are mutually
 * reachable through it — there is no per-collection privacy at this layer.
 */
export async function createCollectionWithPairedMcp(
  input: CreateCollectionInput,
): Promise<CollectionWithPairedMcp> {
  return db.transaction(async (tx) => {
    const embeddingModelId = await resolveEmbeddingModelId(tx, input.embeddingModelId);

    const [row] = await tx
      .insert(collection)
      .values({ ...input, embeddingModelId })
      .returning();
    if (!row) throw new Error("insert returned no row");
    await insertActiveMembership(tx, row.id, embeddingModelId);

    const mcp = await ensureUniversalEndpointForEmbeddingModel(embeddingModelId, "api_key", tx);

    return { collection: row, mcpServer: mcp };
  });
}

/**
 * Operator-facing create flow: a Collection can be born private or with a
 * paired knowledge MCP endpoint. When exposure is enabled the two rows are
 * inserted in one transaction so the UI never observes half-created state.
 */
export async function createCollectionWithOptionalMcp(
  input: CreateCollectionInput & { mcpExposure?: CollectionMcpExposureInput },
): Promise<CollectionWithOptionalMcp> {
  const exposure = input.mcpExposure;
  if (exposure?.enabled !== true) {
    const { mcpExposure: _mcpExposure, ...collectionInput } = input;
    return { collection: await createCollection(collectionInput), mcpServer: null };
  }

  return db.transaction(async (tx) => {
    const embeddingModelId = await resolveEmbeddingModelId(tx, input.embeddingModelId);

    const [row] = await tx
      .insert(collection)
      .values({
        slug: input.slug,
        name: input.name,
        embeddingModelId,
      })
      .returning();
    if (!row) throw new Error("insert returned no row");
    await insertActiveMembership(tx, row.id, embeddingModelId);

    // The universal endpoint owns its own identity (slug/name) and is shared
    // across the model's collections, so the per-collection `exposure.slug`/
    // `exposure.name` no longer apply; only the auth mode carries through.
    const mcp = await ensureUniversalEndpointForEmbeddingModel(
      embeddingModelId,
      exposure.auth?.mode ?? "api_key",
      tx,
    );

    return { collection: row, mcpServer: mcp };
  });
}

export async function listCollections(): Promise<CollectionPublic[]> {
  const registry = await getActiveConfigRegistry();
  const rows = await db.select().from(collection);
  if (!registry.activeVersion) return rows;
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const out: CollectionPublic[] = [];
  for (const entry of registry.collections.all) {
    const row = rowById.get(entry.id);
    // Only `name` is document config; embeddingModelId is the operational pin.
    if (row) out.push({ ...row, name: entry.name });
  }
  return out;
}

/**
 * Collections that share an embedding model — the dynamic membership set behind
 * a `kind='universal'` MCP endpoint. A universal endpoint searches *all* of
 * these at request time, so a freshly-created collection becomes reachable with
 * no provisioning step and a deleted one drops out with no cleanup.
 *
 * `tagKey` narrows to collections carrying that system resource tag — used to
 * carve out the `feeds` / `open_eplatform` subsets that `search_feeds` /
 * `search_eservices` are scoped to (those tools want only the matching corpus,
 * not the model's whole collection set).
 *
 * Returns `{ id, name }` so callers can build the tool scope copy without a
 * second lookup. Resolved per request (no cache yet) — a single indexed query;
 * see the universal materializer for the caching follow-up.
 */
export async function listCollectionsByEmbeddingModel(
  embeddingModelId: string,
  opts: { tagKey?: string } = {},
): Promise<{ id: string; name: string }[]> {
  // Membership is resolved by the operational pin (collection.embedding_model_id);
  // the names — and which collections are still exposed — come from the document.
  const rows =
    opts.tagKey !== undefined
      ? await db
          .select({ id: collection.id, name: collection.name })
          .from(collection)
          .innerJoin(
            resourceTag,
            and(
              eq(resourceTag.resourceType, "collection"),
              eq(resourceTag.resourceId, collection.id),
              eq(resourceTag.key, opts.tagKey),
            ),
          )
          .where(eq(collection.embeddingModelId, embeddingModelId))
      : await db
          .select({ id: collection.id, name: collection.name })
          .from(collection)
          .where(eq(collection.embeddingModelId, embeddingModelId));

  const registry = await getActiveConfigRegistry();
  if (!registry.activeVersion) return rows;
  return rows
    .filter((r) => registry.collections.byId.has(r.id))
    .map((r) => ({ id: r.id, name: registry.collections.byId.get(r.id)!.name }));
}

export type CollectionWithStats = CollectionRow & {
  modelName: string;
  modelId: string;
  dim: number;
  sourceCount: number;
  fileCount: number;
  lastCrawlStartedAt: Date | null;
  tags: ResourceTagRow[];
};

/**
 * One query — collection + pinned model + source count + uploaded-file count
 * + most-recent crawl across all of the collection's sources. LEFT JOINs so
 * a Collection with zero sources / zero crawl runs / zero files still
 * returns a row. `COUNT(DISTINCT …)` is required because the LEFT JOINs
 * fan out — without DISTINCT every crawl_run multiplies the file count.
 *
 * If `crawl_run` grows large, swap the inner `LEFT JOIN crawl_run` for a
 * pre-aggregated subquery on `crawl_run(crawl_source_id, MAX(started_at))`
 * — it's index-friendly on `crawl_source_id` and avoids aggregating raw
 * rows in the main query plan.
 */
export async function listCollectionsWithStats(): Promise<CollectionWithStats[]> {
  const rows = await db
    .select({
      id: collection.id,
      slug: collection.slug,
      name: collection.name,
      embeddingModelId: collection.embeddingModelId,
      createdAt: collection.createdAt,
      modelName: embeddingModel.name,
      modelId: embeddingModel.modelName,
      dim: embeddingModel.dim,
      sourceCount: sql<number>`COUNT(DISTINCT ${collectionSource.crawlSourceId})::int`,
      fileCount: sql<number>`COUNT(DISTINCT ${uploadedFile.id})::int`,
      lastCrawlStartedAt: sql<Date | null>`MAX(${crawlRun.startedAt})`,
    })
    .from(collection)
    .leftJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .leftJoin(collectionSource, eq(collectionSource.collectionId, collection.id))
    .leftJoin(crawlSource, eq(crawlSource.id, collectionSource.crawlSourceId))
    .leftJoin(crawlRun, eq(crawlRun.crawlSourceId, crawlSource.id))
    .leftJoin(uploadedFile, eq(uploadedFile.collectionId, collection.id))
    .groupBy(collection.id, embeddingModel.id)
    .orderBy(sql`${collection.createdAt} DESC`);
  const tagsByCollection = groupTagsByResourceId(
    await listResourceTags(
      "collection",
      rows.map((row) => row.id),
    ),
  );
  // Document-driven: a collection absent from the active version is hidden
  // (anchor + corpus preserved); name + the pinned model's display fields come
  // from the registry, with the row as the no-active-version fallback.
  const registry = await getActiveConfigRegistry();
  return rows
    .filter((row) => !registry.activeVersion || registry.collections.byId.has(row.id))
    .map((row) => {
      const colEntry = registry.activeVersion ? registry.collections.byId.get(row.id) : undefined;
      const modelEntry = registry.activeVersion
        ? registry.embeddingModels.byId.get(row.embeddingModelId)
        : undefined;
      return {
        ...(row as Omit<CollectionWithStats, "tags">),
        name: colEntry?.name ?? row.name,
        modelName: modelEntry?.name ?? (row.modelName as string),
        modelId: modelEntry?.modelName ?? (row.modelId as string),
        dim: modelEntry?.dim ?? (row.dim as number),
        tags: tagsByCollection.get(row.id) ?? [],
      };
    });
}

export async function loadCollectionBySlug(slug: string): Promise<CollectionRow | null> {
  const [row] = await db.select().from(collection).where(eq(collection.slug, slug)).limit(1);
  if (!row) return null;
  const registry = await getActiveConfigRegistry();
  const entry = registry.activeVersion ? registry.collections.byId.get(row.id) : undefined;
  return entry ? { ...row, name: entry.name } : row;
}

export type UpdateCollectionInput = {
  name?: string;
};

export async function updateCollection(
  slug: string,
  input: UpdateCollectionInput,
): Promise<CollectionPublic | null> {
  const patch: Partial<typeof collection.$inferInsert> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (Object.keys(patch).length === 0) {
    return loadCollectionBySlug(slug);
  }
  const [updated] = await db
    .update(collection)
    .set(patch)
    .where(eq(collection.slug, slug))
    .returning();
  return updated ?? null;
}

/**
 * Delete the collection in one transaction. There is no per-collection MCP
 * server to cascade anymore — the collection was reachable through its model's
 * shared **universal endpoint**, which it leaves implicitly (membership is
 * resolved by `embedding_model_id` at request time), so the endpoint persists
 * for the model's remaining collections and needs no cleanup here.
 */
export async function deleteCollectionBySlug(slug: string): Promise<string | null> {
  const deleted = await db
    .delete(collection)
    .where(eq(collection.slug, slug))
    .returning({ id: collection.id });
  const id = deleted[0]?.id ?? null;
  // Drop the collection's Tier-2 derived search tables (no reconcile needed —
  // the collection is gone, so the desired set is empty by definition).
  if (id) {
    await dropDerivedTablesForCollection(id);
  }
  return id;
}
