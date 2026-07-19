/**
 * Source-mix counts for a service's declared knowledge — how many configured
 * `data_source` rows of each kind the collections carry. `manual_upload`
 * container rows are reported but excluded from `nonFileCount`: service
 * surfaces render uploads from per-file counts and use this value only to
 * describe the configured source mix. Publication readiness comes from
 * `source_document`/upload pipeline state, never source-row existence.
 */
import { and, count, desc, inArray, ne } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { dataSource, uploadedFile } from "@/lib/db/schema";
import { TABULAR_MIME_TYPES } from "@/lib/files/tabular";

export type DataSourceKind = (typeof dataSource.$inferSelect)["kind"];

export type SourceKindCounts = Partial<Record<DataSourceKind, number>>;

export type ServiceSourceStats = {
  byKind: SourceKindCounts;
  byCollection: Map<string, SourceKindCounts>;
  /** Configured non-file sources (web/dataset/curated/push). */
  nonFileCount: number;
};

export async function loadServiceSourceStats(collectionIds: string[]): Promise<ServiceSourceStats> {
  if (collectionIds.length === 0) return { byKind: {}, byCollection: new Map(), nonFileCount: 0 };
  const rows = await db
    .select({ collectionId: dataSource.collectionId, kind: dataSource.kind, total: count() })
    .from(dataSource)
    .where(inArray(dataSource.collectionId, collectionIds))
    .groupBy(dataSource.collectionId, dataSource.kind);
  const byKind: SourceKindCounts = {};
  const byCollection = new Map<string, SourceKindCounts>();
  let nonFileCount = 0;
  for (const row of rows) {
    byKind[row.kind] = (byKind[row.kind] ?? 0) + row.total;
    const perCollection = byCollection.get(row.collectionId) ?? {};
    perCollection[row.kind] = row.total;
    byCollection.set(row.collectionId, perCollection);
    if (row.kind !== "manual_upload") nonFileCount += row.total;
  }
  return { byKind, byCollection, nonFileCount };
}

/**
 * Uploaded tabular files (CSV/XLSX) across the declared collections. Keyed on
 * MIME rather than `tabular_metadata` so still-queued uploads count too — the
 * Dataset-capability hint should fire while the 10 CSVs are ingesting, not
 * after. Failed uploads never become queryable tables and are excluded.
 */
export async function countTabularFiles(collectionIds: string[]): Promise<number> {
  if (collectionIds.length === 0) return 0;
  const [row] = await db
    .select({ total: count() })
    .from(uploadedFile)
    .where(
      and(
        inArray(uploadedFile.collectionId, collectionIds),
        inArray(uploadedFile.mimeType, TABULAR_MIME_TYPES),
        ne(uploadedFile.status, "failed"),
      ),
    );
  return row?.total ?? 0;
}

export type ServiceSourceRow = {
  id: string;
  kind: Exclude<DataSourceKind, "manual_upload">;
  name: string;
  collectionId: string;
};

/**
 * The configured non-file sources across a service's declared collections —
 * what the builder's knowledge step lists so an attached website/dataset/
 * curated/push source is visible in the main flow, not only on the
 * collection page.
 */
export async function listServiceSources(collectionIds: string[]): Promise<ServiceSourceRow[]> {
  if (collectionIds.length === 0) return [];
  const rows = await db
    .select({
      id: dataSource.id,
      kind: dataSource.kind,
      name: dataSource.name,
      collectionId: dataSource.collectionId,
    })
    .from(dataSource)
    .where(
      and(inArray(dataSource.collectionId, collectionIds), ne(dataSource.kind, "manual_upload")),
    )
    .orderBy(desc(dataSource.createdAt));
  return rows as ServiceSourceRow[];
}
