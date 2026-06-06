import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, crawlSource, dataSource, sourceDocument } from "@/lib/db/schema";

export type DataSourceRow = typeof dataSource.$inferSelect;

export type DataSourcePublic = Omit<DataSourceRow, "config">;

export type DataSourceOverviewItem = DataSourcePublic & {
  collectionName: string;
  collectionSlug: string;
  documentCount: number;
  readyDocumentCount: number;
  failedDocumentCount: number;
};

function publicShape(row: DataSourceRow): DataSourcePublic {
  const { config: _config, ...rest } = row;
  return rest;
}

export function slugFromName(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || "push-source";
}

async function loadCollectionBySlug(slug: string): Promise<{ id: string } | null> {
  const [row] = await db
    .select({ id: collection.id })
    .from(collection)
    .where(eq(collection.slug, slug))
    .limit(1);
  return row ?? null;
}

export async function createPushDataSourceForCollection(
  collectionSlug: string,
  input: { name: string; slug?: string },
): Promise<DataSourcePublic> {
  const col = await loadCollectionBySlug(collectionSlug);
  if (!col) throw new Error(`collection ${collectionSlug} not found`);

  const [row] = await db
    .insert(dataSource)
    .values({
      collectionId: col.id,
      kind: "push",
      name: input.name,
      slug: input.slug ?? slugFromName(input.name),
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return publicShape(row);
}

/**
 * Rename a push data source in a collection (the only mutable field — `slug` is
 * its stable identity). Used by the config engine to converge a `dataSources`
 * spec edit; no-op-safe if the row is gone.
 */
export async function renamePushDataSourceInCollection(
  collectionSlug: string,
  slug: string,
  name: string,
): Promise<DataSourcePublic> {
  const col = await loadCollectionBySlug(collectionSlug);
  if (!col) throw new Error(`collection ${collectionSlug} not found`);
  const [row] = await db
    .update(dataSource)
    .set({ name })
    .where(
      and(
        eq(dataSource.collectionId, col.id),
        eq(dataSource.slug, slug),
        eq(dataSource.kind, "push"),
      ),
    )
    .returning();
  if (!row) throw new Error(`push source ${collectionSlug}/${slug} not found`);
  return publicShape(row);
}

/**
 * Delete a push data source by `(collection, slug)`. The pushed `source_document`
 * rows (and any api-key links) cascade via FK. Only the config engine's
 * prune/removal path calls this — the app UI has no push-source delete.
 */
export async function deletePushDataSourceInCollection(
  collectionSlug: string,
  slug: string,
): Promise<void> {
  const col = await loadCollectionBySlug(collectionSlug);
  if (!col) throw new Error(`collection ${collectionSlug} not found`);
  await db
    .delete(dataSource)
    .where(
      and(
        eq(dataSource.collectionId, col.id),
        eq(dataSource.slug, slug),
        eq(dataSource.kind, "push"),
      ),
    );
}

/**
 * Find-or-create a push data source on a collection, keyed by `(collection,
 * slug)`. Idempotent: returns the existing source when one with that slug
 * already exists, else creates it. Used by the capture-document path so repeated
 * captures funnel into one stable source instead of spawning a source per call.
 */
export async function ensurePushDataSourceForCollection(
  collectionSlug: string,
  input: { name: string; slug: string },
): Promise<DataSourcePublic> {
  const col = await loadCollectionBySlug(collectionSlug);
  if (!col) throw new Error(`collection ${collectionSlug} not found`);
  const [existing] = await db
    .select()
    .from(dataSource)
    .where(
      and(
        eq(dataSource.collectionId, col.id),
        eq(dataSource.kind, "push"),
        eq(dataSource.slug, input.slug),
      ),
    )
    .limit(1);
  if (existing) return publicShape(existing);

  const [row] = await db
    .insert(dataSource)
    .values({ collectionId: col.id, kind: "push", name: input.name, slug: input.slug })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return publicShape(row);
}

export async function listDataSourcesForCollection(
  collectionSlug: string,
): Promise<DataSourcePublic[]> {
  const col = await loadCollectionBySlug(collectionSlug);
  if (!col) return [];
  const rows = await db
    .select()
    .from(dataSource)
    .where(eq(dataSource.collectionId, col.id))
    .orderBy(desc(dataSource.createdAt));
  return rows.map(publicShape);
}

export async function listAllDataSources(): Promise<DataSourceOverviewItem[]> {
  const rows = await db
    .select({
      source: dataSource,
      collectionName: collection.name,
      collectionSlug: collection.slug,
      documentCount: sql<number>`count(${sourceDocument.id})`,
      readyDocumentCount: sql<number>`count(${sourceDocument.id}) filter (where ${sourceDocument.status} = 'ready')`,
      failedDocumentCount: sql<number>`count(${sourceDocument.id}) filter (where ${sourceDocument.status} = 'failed')`,
    })
    .from(dataSource)
    .innerJoin(collection, eq(collection.id, dataSource.collectionId))
    .leftJoin(sourceDocument, eq(sourceDocument.dataSourceId, dataSource.id))
    .groupBy(dataSource.id, collection.name, collection.slug)
    .orderBy(desc(dataSource.createdAt));

  return rows.map((row) => ({
    ...publicShape(row.source),
    collectionName: row.collectionName,
    collectionSlug: row.collectionSlug,
    documentCount: Number(row.documentCount),
    readyDocumentCount: Number(row.readyDocumentCount),
    failedDocumentCount: Number(row.failedDocumentCount),
  }));
}

export async function loadDataSource(id: string): Promise<DataSourcePublic | null> {
  const [row] = await db.select().from(dataSource).where(eq(dataSource.id, id)).limit(1);
  return row ? publicShape(row) : null;
}

export async function ensureWebDataSourceForCollection(input: {
  collectionId: string;
  crawlSourceId: string;
  name?: string;
}): Promise<DataSourcePublic> {
  const [existing] = await db
    .select()
    .from(dataSource)
    .where(
      and(
        eq(dataSource.collectionId, input.collectionId),
        eq(dataSource.crawlSourceId, input.crawlSourceId),
      ),
    )
    .limit(1);
  if (existing) return publicShape(existing);

  const [source] = await db
    .select({ url: crawlSource.url })
    .from(crawlSource)
    .where(eq(crawlSource.id, input.crawlSourceId))
    .limit(1);

  const [row] = await db
    .insert(dataSource)
    .values({
      collectionId: input.collectionId,
      kind: "web",
      name: input.name ?? source?.url ?? "Web source",
      crawlSourceId: input.crawlSourceId,
      config: {},
    })
    .returning();
  if (!row) throw new Error("data_source upsert returned no row");
  return publicShape(row);
}

export async function ensureManualUploadDataSourceForCollection(input: {
  collectionId: string;
}): Promise<DataSourcePublic> {
  const slug = "manual-uploads";
  const [existing] = await db
    .select()
    .from(dataSource)
    .where(and(eq(dataSource.collectionId, input.collectionId), eq(dataSource.slug, slug)))
    .limit(1);
  if (existing) return publicShape(existing);

  const [row] = await db
    .insert(dataSource)
    .values({
      collectionId: input.collectionId,
      kind: "manual_upload",
      name: "Manual uploads",
      slug,
      config: {},
    })
    .returning();
  if (!row) throw new Error("data_source upsert returned no row");
  return publicShape(row);
}

export async function loadPushDataSourceInCollection(
  collectionSlug: string,
  sourceId: string,
): Promise<DataSourcePublic | null> {
  const col = await loadCollectionBySlug(collectionSlug);
  if (!col) return null;
  const [row] = await db
    .select()
    .from(dataSource)
    .where(
      and(
        eq(dataSource.id, sourceId),
        eq(dataSource.collectionId, col.id),
        eq(dataSource.kind, "push"),
      ),
    )
    .limit(1);
  return row ? publicShape(row) : null;
}
