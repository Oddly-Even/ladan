import { and, desc, eq, like, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, crawlSource, dataSource, sourceDocument } from "@/lib/db/schema";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import { slugify } from "@/lib/text/slug";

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

const slugFromName = (name: string): string => slugify(name, "push-source");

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
  input: { name: string },
): Promise<DataSourcePublic> {
  const col = await loadCollectionBySlug(collectionSlug);
  if (!col) throw new Error(`collection ${collectionSlug} not found`);

  const slug = await uniquePushSlug(col.id, input.name);
  const [row] = await db
    .insert(dataSource)
    .values({ collectionId: col.id, kind: "push", name: input.name, slug })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return publicShape(row);
}

/**
 * Derive a slug from the name and make it unique within the collection by
 * appending a numeric suffix (`base`, `base-2`, `base-3`, …). The slug is an
 * internal handle, so readability-then-suffix keeps it greppable in logs and
 * storage paths. The `(collection_id, slug)` unique index is the final backstop
 * against a concurrent-create race.
 */
async function uniquePushSlug(collectionId: string, name: string): Promise<string> {
  const base = slugFromName(name);
  const rows = await db
    .select({ slug: dataSource.slug })
    .from(dataSource)
    .where(and(eq(dataSource.collectionId, collectionId), like(dataSource.slug, `${base}%`)));
  const taken = new Set(rows.map((r) => r.slug).filter((s): s is string => s != null));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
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

/**
 * Delete a push data source and cascade its documents + chunks (FK
 * `on delete cascade`). Returns the owning collection so the caller can
 * reconcile its derived tables, or null when the id is unknown / not a push
 * source.
 */
export async function deletePushDataSource(
  dataSourceId: string,
): Promise<{ collectionId: string } | null> {
  const deleted = await db
    .delete(dataSource)
    .where(and(eq(dataSource.id, dataSourceId), eq(dataSource.kind, "push")))
    .returning({ collectionId: dataSource.collectionId });
  const row = deleted[0];
  if (!row) return null;
  await enqueueReconcileForCollections([row.collectionId]);
  return { collectionId: row.collectionId };
}

/** Pause or resume ingestion for a push source. Returns null for unknown ids. */
export async function setDataSourcePaused(
  dataSourceId: string,
  paused: boolean,
): Promise<DataSourcePublic | null> {
  const [row] = await db
    .update(dataSource)
    .set({ paused })
    .where(eq(dataSource.id, dataSourceId))
    .returning();
  return row ? publicShape(row) : null;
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
