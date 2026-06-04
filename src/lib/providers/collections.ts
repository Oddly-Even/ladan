/**
 * Service layer for `collection` rows. A Collection is a logical grouping of
 * CrawlSources with a pinned embedding model. Each Collection has a 1:1
 * paired `knowledge` MCP server (minted in the same transaction as the
 * collection insert) addressable at `/mcp/{collection.slug}`. The pairing is
 * by slug — there is no FK from `mcp_server` to `collection`. See
 * `src/lib/mcp/provisioning.ts`.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  collection,
  collectionEmbeddingModel,
  collectionSource,
  crawlRun,
  crawlSource,
  embeddingModel,
  mcpServer,
  uploadedFile,
} from "@/lib/db/schema";
import { dropDerivedTablesForCollection } from "@/lib/db/chunk-embedding-tables";
import { type Executor, provisionKnowledgeMcpForCollection } from "@/lib/mcp/provisioning";
import { groupTagsByResourceId, listResourceTags, type ResourceTagRow } from "@/lib/resource-tags";
import {
  pruneGatewayMemberRefs,
  type McpServerAuthInput,
  type McpServerPublic,
} from "@/lib/mcp/mcp-servers";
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
  /**
   * `true` when an upstream integration (via the admin-bearer REST surface)
   * provisioned this collection. Operator UI collapses these rows into an
   * accordion. Edits + deletes remain allowed — it's a display hint, not
   * an authorization gate.
   */
  externallyManaged?: boolean;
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
  const [defaultModel] = await executor
    .select({ id: embeddingModel.id })
    .from(embeddingModel)
    .where(eq(embeddingModel.isDefault, true))
    .limit(1);
  if (!defaultModel) {
    throw new Error(
      "embeddingModelId omitted and no default embedding model configured — set a default at /providers or pass embeddingModelId explicitly",
    );
  }
  return defaultModel.id;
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
 * Atomic create: collection row + paired `knowledge` MCP server. Used by
 * `POST /api/collections`. If MCP provisioning fails (template missing or
 * slug collision), the collection insert rolls back — no half-state. The
 * paired MCP inherits the collection's `externallyManaged` value. It's
 * created in `api_key` auth mode with no inline secret; operators grant
 * access from `/api-keys`. `embeddingModelId` is optional — defaults to
 * the row flagged `is_default = true` when absent.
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

    const mcp = await provisionKnowledgeMcpForCollection(
      {
        collectionSlug: row.slug,
        collectionName: row.name,
        externallyManaged: row.externallyManaged,
      },
      tx,
    );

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
        externallyManaged: input.externallyManaged,
      })
      .returning();
    if (!row) throw new Error("insert returned no row");
    await insertActiveMembership(tx, row.id, embeddingModelId);

    const mcp = await provisionKnowledgeMcpForCollection(
      {
        collectionSlug: row.slug,
        collectionName: row.name,
        mcpSlug: exposure.slug,
        mcpName: exposure.name,
        auth: exposure.auth,
        externallyManaged: row.externallyManaged,
      },
      tx,
    );

    return { collection: row, mcpServer: mcp };
  });
}

export async function listCollections(): Promise<CollectionPublic[]> {
  return db.select().from(collection);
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
      externallyManaged: collection.externallyManaged,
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
  return rows.map((row) => ({
    ...(row as Omit<CollectionWithStats, "tags">),
    tags: tagsByCollection.get(row.id) ?? [],
  }));
}

export async function loadCollectionBySlug(slug: string): Promise<CollectionRow | null> {
  const [row] = await db.select().from(collection).where(eq(collection.slug, slug)).limit(1);
  return row ?? null;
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
 * Delete the collection AND its paired MCP server (matched by slug) in one
 * transaction. The MCP cascade is application-level — there's no FK
 * collection→mcp_server, just the slug coincidence enforced by
 * `createCollectionWithPairedMcp`. Idempotent when the paired MCP is
 * absent (legacy collections, or already deleted).
 */
export async function deleteCollectionBySlug(slug: string): Promise<string | null> {
  const id = await db.transaction(async (tx) => {
    const deleted = await tx
      .delete(collection)
      .where(eq(collection.slug, slug))
      .returning({ id: collection.id });
    const deletedId = deleted[0]?.id ?? null;
    if (deletedId) {
      const deletedServers = await tx
        .delete(mcpServer)
        .where(
          sql`
        ${mcpServer.slug} = ${slug}
        OR (
          ${mcpServer.templateId} = 'knowledge'
          AND ${mcpServer.parameterValues}->'collections' @> ${JSON.stringify([slug])}::jsonb
          AND jsonb_array_length(${mcpServer.parameterValues}->'collections') = 1
        )
      `,
        )
        .returning({ id: mcpServer.id });
      // The paired knowledge server may be a gateway member — prune any dangling
      // refs so the gateway isn't left with a broken "member missing" card.
      await pruneGatewayMemberRefs(tx, new Set(deletedServers.map((s) => s.id)));
    }
    return deletedId;
  });
  // Drop the collection's Tier-2 derived search tables (no reconcile needed —
  // the collection is gone, so the desired set is empty by definition).
  if (id) {
    await dropDerivedTablesForCollection(id);
  }
  return id;
}
