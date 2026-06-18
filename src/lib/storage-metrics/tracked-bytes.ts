/**
 * Fast, S3-free storage estimate + entity counts, computed live from columns
 * the app already maintains. This is the cheap counterpart to the authoritative
 * S3 `measure()` walk: `tracked_bytes` sums the `size_bytes` recorded at upload
 * time across the three file tiers, so it reflects what the app *thinks* it
 * stored. Drift from the real S3 footprint (orphans, untracked sheet CSVs) is
 * exactly what the periodic authoritative sweep exists to surface.
 */
import { sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { db } from "@/lib/db/client";
import {
  chunk,
  collection,
  embeddingCache,
  fileAsset,
  sourceDocument,
  stagedFile,
  uploadedFile,
} from "@/lib/db/schema";

export type TrackedStats = {
  /** SUM(size_bytes) across uploaded_file + file_asset + staged_file. */
  trackedBytes: number;
  fileCount: number;
  chunkCount: number;
  embeddingCacheRows: number;
  collectionCount: number;
  sourceDocumentCount: number;
};

export type CollectionStorage = {
  collectionId: string;
  /** URL slug for linking to the collection detail page (`/collections/{slug}`). */
  slug: string;
  name: string;
  fileBytes: number;
  fileCount: number;
  sourceCount: number;
  /** Total size of this collection's `ce_*` derived vector tables (heap + TOAST
   *  + HNSW indexes) — the real storage driver, attributed by table-name prefix. */
  vectorBytes: number;
};

/** `ce_<coll12hex>_…` prefix a collection's derived tables share — see
 *  `derivedTableName` in `chunk-embedding-tables.ts`. */
function derivedTablePrefix(collectionId: string): string {
  return `ce_${collectionId.replace(/-/g, "").slice(0, 12)}_`;
}

async function sumBytes(table: PgTable, sizeBytes: PgColumn) {
  const [row] = await db
    .select({
      bytes: sql<number>`COALESCE(SUM(${sizeBytes}), 0)::bigint`,
      n: sql<number>`COUNT(*)::int`,
    })
    .from(table);
  return { bytes: Number(row?.bytes ?? 0), count: Number(row?.n ?? 0) };
}

async function countRows(table: PgTable) {
  const [row] = await db.select({ n: sql<number>`COUNT(*)::int` }).from(table);
  return Number(row?.n ?? 0);
}

/** Instance-wide tracked bytes + counts. */
export async function trackedStats(): Promise<TrackedStats> {
  const [
    files,
    assets,
    staged,
    chunkCount,
    embeddingCacheRows,
    collectionCount,
    sourceDocumentCount,
  ] = await Promise.all([
    sumBytes(uploadedFile, uploadedFile.sizeBytes),
    sumBytes(fileAsset, fileAsset.sizeBytes),
    sumBytes(stagedFile, stagedFile.sizeBytes),
    countRows(chunk),
    countRows(embeddingCache),
    countRows(collection),
    countRows(sourceDocument),
  ]);
  return {
    trackedBytes: files.bytes + assets.bytes + staged.bytes,
    // Only `uploaded_file` rows are "files" operators recognize; assets and
    // staged blobs are internal byte tiers folded into trackedBytes.
    fileCount: files.count,
    chunkCount,
    embeddingCacheRows,
    collectionCount,
    sourceDocumentCount,
  };
}

/** Per-collection tracked file bytes + counts, largest-first. */
export async function perCollectionStorage(): Promise<CollectionStorage[]> {
  const fileRows = await db
    .select({
      collectionId: uploadedFile.collectionId,
      bytes: sql<number>`COALESCE(SUM(${uploadedFile.sizeBytes}), 0)::bigint`,
      n: sql<number>`COUNT(*)::int`,
    })
    .from(uploadedFile)
    .where(sql`${uploadedFile.collectionId} IS NOT NULL`)
    .groupBy(uploadedFile.collectionId);

  const sourceRows = await db
    .select({ collectionId: sourceDocument.collectionId, n: sql<number>`COUNT(*)::int` })
    .from(sourceDocument)
    .groupBy(sourceDocument.collectionId);

  const collections = await db
    .select({ id: collection.id, slug: collection.slug, name: collection.name })
    .from(collection);

  // ce_* derived-table sizes, attributed to a collection by name prefix.
  const ceRows = (await db.execute(sql`
    SELECT c.relname AS table, pg_total_relation_size(c.oid)::bigint AS bytes
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'ce_%'
  `)) as unknown as { table: string; bytes: string }[];

  const byId = new Map<string, CollectionStorage>(
    collections.map((c) => [
      c.id,
      {
        collectionId: c.id,
        slug: c.slug,
        name: c.name,
        fileBytes: 0,
        fileCount: 0,
        sourceCount: 0,
        vectorBytes: 0,
      },
    ]),
  );
  for (const r of fileRows) {
    const entry = r.collectionId && byId.get(r.collectionId);
    if (entry) {
      entry.fileBytes = Number(r.bytes);
      entry.fileCount = Number(r.n);
    }
  }
  for (const r of sourceRows) {
    const entry = byId.get(r.collectionId);
    if (entry) entry.sourceCount = Number(r.n);
  }
  for (const entry of byId.values()) {
    const prefix = derivedTablePrefix(entry.collectionId);
    for (const ce of ceRows) {
      if (ce.table.startsWith(prefix)) entry.vectorBytes += Number(ce.bytes);
    }
  }
  return [...byId.values()].sort(
    (a, b) => b.vectorBytes + b.fileBytes - (a.vectorBytes + a.fileBytes),
  );
}
