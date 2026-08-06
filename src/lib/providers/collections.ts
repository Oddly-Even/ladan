/**
 * Service layer for `collection` rows. A Collection is a logical grouping of
 * CrawlSources with a pinned embedding model. Creating a Collection mints its
 * **paired knowledge MCP endpoint** in the same transaction as the collection
 * insert — a plain template-backed server scoped to exactly this collection,
 * recorded on `collection.paired_mcp_server_id`. See
 * `src/lib/mcp/provisioning.ts`.
 */
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  collection,
  collectionEmbeddingModel,
  collectionSource,
  crawlRun,
  crawlSource,
  dataSource,
  embeddingModel,
  mcpServer,
  resourceTag,
  uploadedFile,
} from "@/lib/db/schema";
import { dropDerivedTablesForCollection } from "@/lib/db/chunk-embedding-tables";
import { deleteUploadedFilesForCollection } from "@/lib/files/uploaded-files";
import { type Executor, ensurePairedKnowledgeEndpoint } from "@/lib/mcp/provisioning";
import { clearResolutionCache } from "@/lib/mcp/templates/materialize";
import { groupTagsByResourceId, listResourceTags, type ResourceTagRow } from "@/lib/resource-tags";
import type { McpServerPublic } from "@/lib/mcp/mcp-servers";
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
  /** End-user-facing audience metadata — see the `collection` schema columns. */
  audienceDescription?: string;
  exampleQuestions?: string[];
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

/**
 * Atomic create: collection row + its **paired knowledge MCP endpoint**. Used
 * by `POST /api/collections` and the operator create flow (every collection
 * gets its own endpoint — there is no opt-out). The endpoint is a plain
 * template-backed server (`knowledge`, search-only defaults) scoped to exactly
 * this collection, `api_key`-mode with no inline secret; operators grant access
 * from `/api-keys` and can expose the collection through further endpoints from
 * the MCP servers page. `embeddingModelId` is optional — defaults to the row
 * flagged `is_default = true` when absent.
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

    const mcp = await ensurePairedKnowledgeEndpoint(row, tx);

    return { collection: { ...row, pairedMcpServerId: mcp.id }, mcpServer: mcp };
  });
}

/** All collections. */
export async function listCollections(): Promise<CollectionPublic[]> {
  return db.select().from(collection);
}

export type CollectionTabularState = "pending" | "ready";

/**
 * Tabular (csv/xlsx) availability per collection — the data the
 * collection-scoped dataset tools (`tabular` bundle) can query. Feeds the
 * grant editor's availability hint on the Dataset capability.
 *
 * `ready` = ≥1 ingested tabular file is queryable right now. `pending` = a
 * dataset-kind source is configured but no file has finished ingesting —
 * intent counts: a freshly installed dataset source pulls its files
 * asynchronously, and the grant wizard is typically opened before the first
 * pull lands, so configuration alone must already read as tabular.
 */
export async function listCollectionTabularStates(): Promise<Map<string, CollectionTabularState>> {
  const [readyRows, datasetRows] = await Promise.all([
    db
      .selectDistinct({ collectionId: uploadedFile.collectionId })
      .from(uploadedFile)
      .where(
        and(
          isNotNull(uploadedFile.collectionId),
          isNotNull(uploadedFile.tabularMetadata),
          eq(uploadedFile.status, "ready"),
        ),
      ),
    db
      .selectDistinct({ collectionId: dataSource.collectionId })
      .from(dataSource)
      .where(eq(dataSource.kind, "dataset")),
  ]);
  const states = new Map<string, CollectionTabularState>();
  for (const r of datasetRows) states.set(r.collectionId, "pending");
  for (const r of readyRows) if (r.collectionId) states.set(r.collectionId, "ready");
  return states;
}

/**
 * Resolve a set of collection ids to `{ id, name }`, optionally narrowed to
 * collections carrying a system resource tag — used to carve out the `feeds` /
 * `open_eplatform` subsets that `search_feeds` / `search_eservices` are scoped
 * to (those tools want only the matching corpus, not the whole set). Used by
 * the grant chat surface, which builds its tool scope from the grant's
 * explicit collection set.
 */
/** The slugs of the given collection ids (unknown ids are skipped). */
export async function collectionSlugsByIds(ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ slug: collection.slug })
    .from(collection)
    .where(inArray(collection.id, ids));
  return rows.map((r) => r.slug);
}

export async function listCollectionsByIds(
  ids: string[],
  opts: { tagKey?: string } = {},
): Promise<{ id: string; name: string; audienceDescription: string | null }[]> {
  if (ids.length === 0) return [];
  const fields = {
    id: collection.id,
    name: collection.name,
    audienceDescription: collection.audienceDescription,
  };
  if (opts.tagKey !== undefined) {
    return db
      .select(fields)
      .from(collection)
      .innerJoin(
        resourceTag,
        and(
          eq(resourceTag.resourceType, "collection"),
          eq(resourceTag.resourceId, collection.id),
          eq(resourceTag.key, opts.tagKey),
        ),
      )
      .where(inArray(collection.id, ids));
  }
  return db.select(fields).from(collection).where(inArray(collection.id, ids));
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
      audienceDescription: collection.audienceDescription,
      exampleQuestions: collection.exampleQuestions,
      createdAt: collection.createdAt,
      modelName: embeddingModel.name,
      modelId: embeddingModel.modelName,
      dim: embeddingModel.dim,
      sourceCount: sql<number>`COUNT(DISTINCT ${collectionSource.crawlSourceId})::int`,
      fileCount: sql<number>`COUNT(DISTINCT ${uploadedFile.id})::int`,
      // .mapWith applies the column's driver-value mapping — without it the raw
      // aggregate comes back as a string at runtime despite the Date type.
      lastCrawlStartedAt: sql<Date | null>`MAX(${crawlRun.startedAt})`.mapWith(crawlRun.startedAt),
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

export async function loadCollectionById(id: string): Promise<CollectionRow | null> {
  const [row] = await db.select().from(collection).where(eq(collection.id, id)).limit(1);
  return row ?? null;
}

export type UpdateCollectionInput = {
  name?: string;
  /** End-user-facing audience metadata; `null` clears the field. */
  audienceDescription?: string | null;
  exampleQuestions?: string[] | null;
};

export async function updateCollection(
  slug: string,
  input: UpdateCollectionInput,
): Promise<CollectionPublic | null> {
  const patch: Partial<typeof collection.$inferInsert> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.audienceDescription !== undefined)
    patch.audienceDescription = input.audienceDescription;
  if (input.exampleQuestions !== undefined) patch.exampleQuestions = input.exampleQuestions;
  if (Object.keys(patch).length === 0) {
    return loadCollectionBySlug(slug);
  }
  const [updated] = await db
    .update(collection)
    .set(patch)
    .where(eq(collection.slug, slug))
    .returning();
  // Tool descriptions carry the collection's name + audience description
  // (corpus scope suffix); the materialize cache won't see this edit on its
  // own, so flush it.
  if (updated) clearResolutionCache();
  return updated ?? null;
}

/**
 * Delete the collection and its paired knowledge MCP endpoint in one
 * transaction, plus everything the FK cascade alone would strand:
 *
 * - Uploaded files go through `deleteUploadedFile` so the S3 objects (and
 *   xlsx sheet siblings) are removed with the rows.
 * - Crawl sources whose ONLY collection link this was are deleted — same
 *   semantics as `unlinkSourceFromCollection`'s last-link path. Left alive,
 *   the refresh sweep would keep scheduling them and every run would fail
 *   ("not linked to any Collection"), and /open-data would keep listing
 *   installed catalog sources that crawl into nothing. Sources shared with
 *   other collections (URL dedup) are left untouched.
 * - `resource_tag` rows (polymorphic, no FK) for the collection and the
 *   deleted sources.
 *
 * Endpoints the operator wired the collection into by hand are left alone
 * (their materialization drops the now-unresolvable slug per request).
 */
export async function deleteCollectionBySlug(slug: string): Promise<string | null> {
  const [existing] = await db
    .select({ id: collection.id })
    .from(collection)
    .where(eq(collection.slug, slug))
    .limit(1);
  if (!existing) return null;

  // S3 teardown first — the rows must still exist to find the object keys.
  await deleteUploadedFilesForCollection(existing.id);

  // Crawl sources reachable only through this collection.
  const lastLinkRows = await db
    .select({ crawlSourceId: collectionSource.crawlSourceId })
    .from(collectionSource)
    .where(
      and(
        eq(collectionSource.collectionId, existing.id),
        sql`NOT EXISTS (
          SELECT 1 FROM ${collectionSource} cs2
          WHERE cs2.crawl_source_id = ${collectionSource.crawlSourceId}
            AND cs2.collection_id <> ${existing.id}
        )`,
      ),
    );
  const orphanSourceIds = lastLinkRows.map((r) => r.crawlSourceId);

  const id = await db.transaction(async (tx) => {
    const deleted = await tx
      .delete(collection)
      .where(eq(collection.id, existing.id))
      .returning({ id: collection.id, pairedMcpServerId: collection.pairedMcpServerId });
    const row = deleted[0];
    if (!row) return null;
    if (row.pairedMcpServerId) {
      await tx.delete(mcpServer).where(eq(mcpServer.id, row.pairedMcpServerId));
    }
    if (orphanSourceIds.length > 0) {
      await tx.delete(crawlSource).where(inArray(crawlSource.id, orphanSourceIds));
      await tx
        .delete(resourceTag)
        .where(
          and(
            eq(resourceTag.resourceType, "crawl_source"),
            inArray(resourceTag.resourceId, orphanSourceIds),
          ),
        );
    }
    await tx
      .delete(resourceTag)
      .where(and(eq(resourceTag.resourceType, "collection"), eq(resourceTag.resourceId, row.id)));
    return row.id;
  });
  // Drop the collection's Tier-2 derived search tables (no reconcile needed —
  // the collection is gone, so the desired set is empty by definition).
  if (id) {
    await dropDerivedTablesForCollection(id);
  }
  return id;
}
