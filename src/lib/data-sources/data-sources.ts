import { and, desc, eq, inArray, isNotNull, like, sql } from "drizzle-orm";
import type { AuthorityTier } from "@/lib/authority/tiers";
import {
  defaultSensitivityForSourceKind,
  type SensitivityLevel,
} from "@/lib/confidentiality/levels";
import { db } from "@/lib/db/client";
import { collection, crawlSource, dataSource, sourceDocument, uploadedFile } from "@/lib/db/schema";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import { deleteUploadedFilesForDataSource } from "@/lib/files/uploaded-files";
import { slugify } from "@/lib/text/slug";

export type DataSourceRow = typeof dataSource.$inferSelect;

export type DataSourcePublic = Omit<DataSourceRow, "config"> & {
  /** Pull cadence (`config.refreshIntervalMinutes`) for dataset sources; null otherwise. */
  refreshIntervalMinutes: number | null;
};

export type DataSourceOverviewItem = DataSourcePublic & {
  collectionName: string;
  collectionSlug: string;
  documentCount: number;
  readyDocumentCount: number;
  failedDocumentCount: number;
  /** Documents currently mid-ingest (`pending`/`indexing`) — the live "Indexerar" signal. */
  indexingDocumentCount: number;
  /**
   * `max(source_document.updated_at)` across the source's documents — for
   * curated sources this is the last manual edit; for ingested kinds it is the
   * last ingest touch (re-embeds/status resets also bump it). Null when the
   * source has no documents.
   */
  lastDocumentUpdatedAt: Date | null;
  /**
   * Catalog provenance for dataset sources (`config.catalogEntryId`) — the
   * /open-data gallery's installed badge. Null for other kinds (the config
   * blob itself stays internal).
   */
  catalogEntryId: string | null;
  /**
   * Tabular content tallies for dataset sources. Their content lands as
   * `uploaded_file` rows with tabular metadata — never `source_document` — so
   * the documentCount columns always read 0 for them; these are the honest
   * numbers. Null for every other kind.
   */
  tabularFileCount: number | null;
  tabularRowCount: number | null;
};

/** Per-source OKF document-type tallies (`metadata->>'type'`), busiest first. */
export type CuratedTypeCount = { type: string; count: number };

/**
 * Document-type breakdown for curated sources, keyed by data-source id. The OKF
 * `type` is stored verbatim in `source_document.metadata` at write time, so a
 * single grouped scan powers the catalog cards' per-type chips (no per-doc
 * frontmatter parse). Untyped rows fall back to "document" (the OKF default).
 */
export async function curatedTypeCountsBySource(
  sourceIds: string[],
): Promise<Map<string, CuratedTypeCount[]>> {
  const out = new Map<string, CuratedTypeCount[]>();
  if (sourceIds.length === 0) return out;
  const typeExpr = sql<string>`coalesce(${sourceDocument.metadata} ->> 'type', 'document')`;
  const rows = await db
    .select({
      dataSourceId: sourceDocument.dataSourceId,
      type: typeExpr,
      count: sql<number>`count(*)::int`,
    })
    .from(sourceDocument)
    .where(and(eq(sourceDocument.kind, "curated"), inArray(sourceDocument.dataSourceId, sourceIds)))
    .groupBy(sourceDocument.dataSourceId, typeExpr);
  for (const row of rows) {
    const list = out.get(row.dataSourceId) ?? [];
    list.push({ type: row.type, count: row.count });
    out.set(row.dataSourceId, list);
  }
  for (const list of out.values())
    list.sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
  return out;
}

function publicShape(row: DataSourceRow): DataSourcePublic {
  const { config, ...rest } = row;
  return {
    ...rest,
    refreshIntervalMinutes:
      row.kind === "dataset" && typeof config.refreshIntervalMinutes === "number"
        ? config.refreshIntervalMinutes
        : null,
  };
}

const slugFromName = (name: string): string => slugify(name, "push-source");

type DbExecutor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Slug base for a web data source: the URL hostname when the name is a URL
 * (`https://sundsvall.se` → `sundsvall-se`), else the slugified name.
 */
export function webSourceSlug(name: string): string {
  let base = name;
  try {
    base = new URL(name).hostname;
  } catch {
    // Not a URL — slugify the name as-is.
  }
  return slugify(base, "web-source");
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
  input: { name: string },
): Promise<DataSourcePublic> {
  const col = await loadCollectionBySlug(collectionSlug);
  if (!col) throw new Error(`collection ${collectionSlug} not found`);

  const slug = await uniquePushSlug(col.id, input.name);
  const [row] = await db
    .insert(dataSource)
    .values({
      collectionId: col.id,
      kind: "push",
      name: input.name,
      slug,
      sensitivity: defaultSensitivityForSourceKind("push"),
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return publicShape(row);
}

/**
 * Make a slug base unique within the collection by appending a numeric suffix
 * (`base`, `base-2`, `base-3`, …). The slug is an internal handle, so
 * readability-then-suffix keeps it greppable in logs and storage paths. The
 * `(collection_id, slug)` unique index is the final backstop against a
 * concurrent-create race.
 */
export async function uniqueDataSourceSlug(
  executor: DbExecutor,
  collectionId: string,
  base: string,
): Promise<string> {
  const rows = await executor
    .select({ slug: dataSource.slug })
    .from(dataSource)
    .where(and(eq(dataSource.collectionId, collectionId), like(dataSource.slug, `${base}%`)));
  const taken = new Set(rows.map((r) => r.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

const uniquePushSlug = (collectionId: string, name: string): Promise<string> =>
  uniqueDataSourceSlug(db, collectionId, slugFromName(name));

/**
 * Create a dataset source: a scheduled open-data pull (source-catalog
 * `dataset` entry) landing tabular files in the collection. The provider
 * config lives in `config`; `next_refresh_at = now()` so the next sweep tick
 * (≤1 min) runs the first pull — the caller may also enqueue one immediately.
 */
/**
 * Set a source's provenance tier and re-tier all of its documents in one
 * transaction (see `src/lib/authority/tiers.ts`). No re-embed / reconcile —
 * `authority_tier` is not part of any content hash and search reads it live
 * from `source_document`. Returns null when the id is unknown.
 *
 * Classification is a property of the SOURCE, not of a space-link. A web crawl
 * source has one `data_source` per linked space, so the change fans out to every
 * sibling link (same `crawl_source_id`) and their documents. A space's own
 * classification is then derived (low-water authority, high-water sensitivity).
 */
type SourceLinkSet = { ids: string[]; collectionId: string };

async function sourceLinkSet(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  dataSourceId: string,
): Promise<SourceLinkSet | null> {
  const [ds] = await tx
    .select({
      id: dataSource.id,
      collectionId: dataSource.collectionId,
      crawlSourceId: dataSource.crawlSourceId,
    })
    .from(dataSource)
    .where(eq(dataSource.id, dataSourceId));
  if (!ds) return null;
  // Non-crawl sources are 1:1 with their data_source; crawl sources fan out.
  if (!ds.crawlSourceId) return { ids: [ds.id], collectionId: ds.collectionId };
  const siblings = await tx
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(eq(dataSource.crawlSourceId, ds.crawlSourceId));
  return { ids: siblings.map((s) => s.id), collectionId: ds.collectionId };
}

export async function setDataSourceAuthorityTier(
  dataSourceId: string,
  tier: AuthorityTier,
): Promise<{ collectionId: string } | null> {
  return db.transaction(async (tx) => {
    const set = await sourceLinkSet(tx, dataSourceId);
    if (!set) return null;
    await tx.update(dataSource).set({ authorityTier: tier }).where(inArray(dataSource.id, set.ids));
    await tx
      .update(sourceDocument)
      .set({ authorityTier: tier })
      .where(inArray(sourceDocument.dataSourceId, set.ids));
    return { collectionId: set.collectionId };
  });
}

/**
 * Set a source's confidentiality tier and re-label all of its documents in one
 * transaction (see `src/lib/confidentiality/levels.ts`). No re-embed / reconcile
 * — `sensitivity` is not part of any content hash and the gate reads it live.
 * Fans out across the source's space-links exactly like the authority setter.
 * Returns null when the id is unknown.
 */
export async function setDataSourceSensitivity(
  dataSourceId: string,
  level: SensitivityLevel,
): Promise<{ collectionId: string } | null> {
  return db.transaction(async (tx) => {
    const set = await sourceLinkSet(tx, dataSourceId);
    if (!set) return null;
    await tx.update(dataSource).set({ sensitivity: level }).where(inArray(dataSource.id, set.ids));
    await tx
      .update(sourceDocument)
      .set({ sensitivity: level })
      .where(inArray(sourceDocument.dataSourceId, set.ids));
    return { collectionId: set.collectionId };
  });
}

export async function createDatasetSourceForCollection(
  collectionSlug: string,
  input: { name: string; config: Record<string, unknown>; authorityTier?: AuthorityTier },
): Promise<DataSourcePublic> {
  const col = await loadCollectionBySlug(collectionSlug);
  if (!col) throw new Error(`collection ${collectionSlug} not found`);

  const slug = await uniquePushSlug(col.id, input.name);
  const [row] = await db
    .insert(dataSource)
    .values({
      collectionId: col.id,
      kind: "dataset",
      name: input.name,
      slug,
      config: input.config,
      nextRefreshAt: new Date(),
      ...(input.authorityTier ? { authorityTier: input.authorityTier } : {}),
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return publicShape(row);
}

/**
 * Delete a dataset source. Its `uploaded_file` rows would cascade away with
 * the FK, but the S3 objects (and xlsx sheet siblings) would orphan — so the
 * files are deleted explicitly first (one per KPI group; operator-sized).
 * Returns null when the id is unknown / not a dataset source.
 */
export async function deleteDatasetSource(
  dataSourceId: string,
): Promise<{ collectionId: string } | null> {
  const [row] = await db
    .select({ id: dataSource.id, collectionId: dataSource.collectionId })
    .from(dataSource)
    .where(and(eq(dataSource.id, dataSourceId), eq(dataSource.kind, "dataset")))
    .limit(1);
  if (!row) return null;

  await deleteUploadedFilesForDataSource(dataSourceId);

  await db.delete(dataSource).where(eq(dataSource.id, dataSourceId));
  await enqueueReconcileForCollections([row.collectionId]);
  return { collectionId: row.collectionId };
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
    .values({
      collectionId: col.id,
      kind: "push",
      name: input.name,
      slug: input.slug,
      sensitivity: defaultSensitivityForSourceKind("push"),
    })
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

/**
 * File + row tallies from `uploaded_file.tabular_metadata` for dataset
 * sources. Row counts come from the cached sheet metadata, summed in JS —
 * per-source file counts are operator-sized, so no jsonb aggregation in SQL.
 */
export async function tabularStatsForDataSources(
  sourceIds: string[],
): Promise<Map<string, { fileCount: number; rowCount: number }>> {
  const out = new Map<string, { fileCount: number; rowCount: number }>();
  if (sourceIds.length === 0) return out;
  const rows = await db
    .select({
      dataSourceId: uploadedFile.dataSourceId,
      tabularMetadata: uploadedFile.tabularMetadata,
    })
    .from(uploadedFile)
    .where(
      and(
        inArray(uploadedFile.dataSourceId, sourceIds),
        isNotNull(uploadedFile.tabularMetadata),
        eq(uploadedFile.status, "ready"),
      ),
    );
  for (const row of rows) {
    if (!row.dataSourceId) continue;
    const cur = out.get(row.dataSourceId) ?? { fileCount: 0, rowCount: 0 };
    cur.fileCount += 1;
    for (const sheet of row.tabularMetadata?.sheets ?? []) cur.rowCount += sheet.rowCount ?? 0;
    out.set(row.dataSourceId, cur);
  }
  return out;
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
      indexingDocumentCount: sql<number>`count(${sourceDocument.id}) filter (where ${sourceDocument.status} in ('pending', 'indexing'))`,
      lastDocumentUpdatedAt: sql<Date | null>`max(${sourceDocument.updatedAt})`,
    })
    .from(dataSource)
    .innerJoin(collection, eq(collection.id, dataSource.collectionId))
    .leftJoin(sourceDocument, eq(sourceDocument.dataSourceId, dataSource.id))
    .groupBy(dataSource.id, collection.name, collection.slug)
    .orderBy(desc(dataSource.createdAt));

  const tabularStats = await tabularStatsForDataSources(
    rows.filter((r) => r.source.kind === "dataset").map((r) => r.source.id),
  );

  return rows.map((row) => ({
    ...publicShape(row.source),
    collectionName: row.collectionName,
    collectionSlug: row.collectionSlug,
    documentCount: Number(row.documentCount),
    readyDocumentCount: Number(row.readyDocumentCount),
    failedDocumentCount: Number(row.failedDocumentCount),
    indexingDocumentCount: Number(row.indexingDocumentCount),
    lastDocumentUpdatedAt: row.lastDocumentUpdatedAt ? new Date(row.lastDocumentUpdatedAt) : null,
    catalogEntryId:
      typeof row.source.config.catalogEntryId === "string"
        ? row.source.config.catalogEntryId
        : null,
    tabularFileCount:
      row.source.kind === "dataset" ? (tabularStats.get(row.source.id)?.fileCount ?? 0) : null,
    tabularRowCount:
      row.source.kind === "dataset" ? (tabularStats.get(row.source.id)?.rowCount ?? 0) : null,
  }));
}

export async function loadDataSource(id: string): Promise<DataSourcePublic | null> {
  const [row] = await db.select().from(dataSource).where(eq(dataSource.id, id)).limit(1);
  return row ? publicShape(row) : null;
}

/**
 * Full provider config of a dataset source, mapped back to the flat param
 * payload the install/update schema uses — backs the /open-data "Redigera"
 * pre-fill. `publicShape` strips `config`, so this reads the raw row. Returns
 * null for unknown ids, non-dataset sources, or a config without a known
 * provider (nothing to edit).
 */
export type DatasetSourceEditData = {
  id: string;
  name: string;
  collectionSlug: string;
  provider: "kolada" | "scb" | "socialstyrelsen";
  catalogEntryId: string | null;
  refreshIntervalMinutes: number;
  payload: {
    municipalityCodes?: string[];
    kpiGroupIds?: string[];
    tableIds?: string[];
    subject?: string;
    filters?: Record<string, number[]>;
  };
};

export async function loadDatasetSourceForEdit(id: string): Promise<DatasetSourceEditData | null> {
  const [row] = await db
    .select({ source: dataSource, collectionSlug: collection.slug })
    .from(dataSource)
    .innerJoin(collection, eq(collection.id, dataSource.collectionId))
    .where(and(eq(dataSource.id, id), eq(dataSource.kind, "dataset")))
    .limit(1);
  if (!row) return null;
  const config = row.source.config;
  const provider = config.provider;
  if (provider !== "kolada" && provider !== "scb" && provider !== "socialstyrelsen") return null;

  const payload: DatasetSourceEditData["payload"] = {};
  if (Array.isArray(config.municipalityCodes))
    payload.municipalityCodes = config.municipalityCodes as string[];
  if (Array.isArray(config.kpiGroupIds)) payload.kpiGroupIds = config.kpiGroupIds as string[];
  if (Array.isArray(config.tableIds)) payload.tableIds = config.tableIds as string[];
  if (typeof config.subject === "string") payload.subject = config.subject;
  if (config.filters && typeof config.filters === "object")
    payload.filters = config.filters as Record<string, number[]>;

  return {
    id: row.source.id,
    name: row.source.name,
    collectionSlug: row.collectionSlug,
    provider,
    catalogEntryId: typeof config.catalogEntryId === "string" ? config.catalogEntryId : null,
    refreshIntervalMinutes:
      typeof config.refreshIntervalMinutes === "number" ? config.refreshIntervalMinutes : 24 * 60,
    payload,
  };
}

/**
 * Rewrite a dataset source's name + provider config and reset `next_refresh_at`
 * to now so the next sweep (or an explicit `enqueueDatasetPull`) re-pulls with
 * the new selection. Returns the owning collection, or null for unknown ids /
 * non-dataset sources.
 */
export async function updateDatasetSourceConfig(
  id: string,
  input: { name: string; config: Record<string, unknown> },
): Promise<{ collectionId: string } | null> {
  const [row] = await db
    .update(dataSource)
    .set({ name: input.name, config: input.config, nextRefreshAt: new Date() })
    .where(and(eq(dataSource.id, id), eq(dataSource.kind, "dataset")))
    .returning({ collectionId: dataSource.collectionId });
  return row ?? null;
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

  const name = input.name ?? source?.url ?? "Web source";
  const [row] = await db
    .insert(dataSource)
    .values({
      collectionId: input.collectionId,
      kind: "web",
      name,
      slug: await uniqueDataSourceSlug(db, input.collectionId, webSourceSlug(name)),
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
      sensitivity: defaultSensitivityForSourceKind("manual_upload"),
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

/**
 * Create a curated source: a hand-authored, markdown-based OKF bundle in the
 * collection. Like push it owns its documents 1:1 via `collection_id`; there is
 * no provider config and no schedule. See docs/curated-knowledge.md.
 */
export async function createCuratedDataSourceForCollection(
  collectionSlug: string,
  input: { name: string },
): Promise<DataSourcePublic> {
  const col = await loadCollectionBySlug(collectionSlug);
  if (!col) throw new Error(`collection ${collectionSlug} not found`);

  const slug = await uniqueDataSourceSlug(db, col.id, slugify(input.name, "curated-source"));
  const [row] = await db
    .insert(dataSource)
    .values({
      collectionId: col.id,
      kind: "curated",
      name: input.name,
      slug,
      sensitivity: defaultSensitivityForSourceKind("curated"),
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return publicShape(row);
}

/**
 * Delete a curated source. Its documents + chunks + relations cascade with the
 * FK; one reconcile then clears the derived search rows. Returns null when the
 * id is unknown / not a curated source.
 */
export async function deleteCuratedDataSource(
  dataSourceId: string,
): Promise<{ collectionId: string } | null> {
  const deleted = await db
    .delete(dataSource)
    .where(and(eq(dataSource.id, dataSourceId), eq(dataSource.kind, "curated")))
    .returning({ collectionId: dataSource.collectionId });
  const row = deleted[0];
  if (!row) return null;
  await enqueueReconcileForCollections([row.collectionId]);
  return { collectionId: row.collectionId };
}

/**
 * Change a dataset source's pull cadence. The next pull is rescheduled from
 * now (there is no last-pull column to anchor on); no sweep jitter — a single
 * operator action should land predictably. Returns null for unknown ids /
 * non-dataset sources.
 */
export async function updateDatasetSourceCadence(
  dataSourceId: string,
  refreshIntervalMinutes: number,
): Promise<DataSourcePublic | null> {
  const [row] = await db
    .update(dataSource)
    .set({
      config: sql`${dataSource.config} || jsonb_build_object('refreshIntervalMinutes', ${refreshIntervalMinutes}::int)`,
      nextRefreshAt: sql`NOW() + ${refreshIntervalMinutes} * interval '1 minute'`,
    })
    .where(and(eq(dataSource.id, dataSourceId), eq(dataSource.kind, "dataset")))
    .returning();
  return row ? publicShape(row) : null;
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
