/**
 * Service layer for `collection` rows. A Collection is a logical grouping of
 * CrawlSources with a pinned embedding model. It does NOT own an MCP
 * endpoint — those live on `mcp_server` rows and reference Collections via
 * `mcp_server_tool.config.collectionId`. See `src/lib/mcp/mcp-servers.ts`.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, embeddingModel } from "@/lib/db/schema";
import type { CollectionRow } from "./types";

export type CreateCollectionInput = {
  slug: string;
  name: string;
  embeddingModelId: string;
};

export type CollectionPublic = CollectionRow;

export async function createCollection(
  input: CreateCollectionInput,
): Promise<CollectionPublic> {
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
