/**
 * Service layer for `collection` rows. A Collection is a logical grouping of
 * CrawlSources with a pinned embedding model. It does NOT own an MCP
 * endpoint — those live on `mcp_server` rows and reference Collections via
 * `mcp_server_tool.config.collectionId`. See `src/lib/mcp/mcp-servers.ts`.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  collection,
  collectionSource,
  crawlRun,
  crawlSource,
  embeddingModel,
  uploadedFile,
} from "@/lib/db/schema";
import type { CollectionRow } from "./types";

export type CreateCollectionInput = {
  slug: string;
  name: string;
  embeddingModelId: string;
};

export type CollectionPublic = CollectionRow;

export async function createCollection(input: CreateCollectionInput): Promise<CollectionPublic> {
  const [model] = await db
    .select({ id: embeddingModel.id })
    .from(embeddingModel)
    .where(eq(embeddingModel.id, input.embeddingModelId))
    .limit(1);
  if (!model) throw new Error(`embedding_model ${input.embeddingModelId} not found`);

  const [row] = await db.insert(collection).values(input).returning();
  if (!row) throw new Error("insert returned no row");
  return row;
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
  return rows as CollectionWithStats[];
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

export async function deleteCollectionBySlug(slug: string): Promise<string | null> {
  const deleted = await db
    .delete(collection)
    .where(eq(collection.slug, slug))
    .returning({ id: collection.id });
  return deleted[0]?.id ?? null;
}
