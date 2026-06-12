import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { sourceDocument, uploadedFile } from "@/lib/db/schema";
import { recordDcatDocumentChanges } from "@/lib/dcat/changelog";
import { DCAT_PROVIDER } from "@/lib/dcat/consumer/types";
import { deleteUploadedFile } from "@/lib/files/uploaded-files";

export async function markSourceDocumentSeenByUrl(
  dataSourceId: string,
  url: string,
  crawlRunId: string,
): Promise<string | null> {
  const [row] = await db
    .update(sourceDocument)
    .set({
      lastSeenAt: new Date(),
      lastSeenCrawlRunId: crawlRunId,
      updatedAt: new Date(),
    })
    .where(and(eq(sourceDocument.dataSourceId, dataSourceId), eq(sourceDocument.externalId, url)))
    .returning({ id: sourceDocument.id });
  return row?.id ?? null;
}

export async function markSourceDocumentsSeenByUrls(
  dataSourceIds: string[],
  urls: string[],
  crawlRunId: string,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (dataSourceIds.length === 0 || urls.length === 0) return out;
  const rows = await db
    .update(sourceDocument)
    .set({
      lastSeenAt: new Date(),
      lastSeenCrawlRunId: crawlRunId,
      updatedAt: new Date(),
    })
    .where(
      and(
        inArray(sourceDocument.dataSourceId, dataSourceIds),
        inArray(sourceDocument.externalId, urls),
      ),
    )
    .returning({ id: sourceDocument.id, url: sourceDocument.externalId });
  for (const row of rows) out.set(row.url, row.id);
  return out;
}

const deletedDocReturning = {
  id: sourceDocument.id,
  collectionId: sourceDocument.collectionId,
  dataSourceId: sourceDocument.dataSourceId,
  externalId: sourceDocument.externalId,
  kind: sourceDocument.kind,
} as const;

type DeletedDocRow = {
  id: string;
  collectionId: string;
  dataSourceId: string;
  externalId: string;
  kind: string;
};

async function recordDeletes(rows: DeletedDocRow[]): Promise<void> {
  await recordDcatDocumentChanges("delete", rows);
}

export async function removeSourceDocumentByUrl(dataSourceId: string, url: string): Promise<void> {
  const deleted = await db
    .delete(sourceDocument)
    .where(and(eq(sourceDocument.dataSourceId, dataSourceId), eq(sourceDocument.externalId, url)))
    .returning(deletedDocReturning);
  await recordDeletes(deleted);
}

export async function pruneSourceDocumentsNotSeenInRun(
  dataSourceIds: string[],
  crawlRunId: string,
): Promise<number> {
  if (dataSourceIds.length === 0) return 0;
  const deleted = await db
    .delete(sourceDocument)
    .where(
      and(
        inArray(sourceDocument.dataSourceId, dataSourceIds),
        inArray(sourceDocument.kind, ["web_page", "e_service"]),
        sql`${sourceDocument.lastSeenCrawlRunId} IS DISTINCT FROM ${crawlRunId}::uuid`,
      ),
    )
    .returning(deletedDocReturning);
  await recordDeletes(deleted);
  return deleted.length;
}

/**
 * Distribution children of harvested DCAT datasets: crawled-file documents
 * and tabular uploaded files whose `linkedFromUrl` is one of the dataset
 * entity IRIs. Deleted whenever their dataset goes (tombstone or snapshot
 * prune) — the run-level orphan sweep can't reach them because the parent
 * page no longer appears in the run.
 */
async function deleteDcatDistributionChildren(
  dataSourceIds: string[],
  entityIris: string[],
): Promise<void> {
  if (entityIris.length === 0) return;
  const fileDocs = await db
    .delete(sourceDocument)
    .where(
      and(
        inArray(sourceDocument.dataSourceId, dataSourceIds),
        eq(sourceDocument.kind, "file"),
        sql`${sourceDocument.metadata}->>'linkedFromUrl' IN ${sql`(${sql.join(
          entityIris.map((iri) => sql`${iri}`),
          sql`, `,
        )})`}`,
      ),
    )
    .returning(deletedDocReturning);
  await recordDeletes(fileDocs);

  const tabular = await db
    .select({ id: uploadedFile.id })
    .from(uploadedFile)
    .where(
      and(
        inArray(uploadedFile.dataSourceId, dataSourceIds),
        inArray(uploadedFile.linkedFromUrl, entityIris),
      ),
    );
  for (const row of tabular) {
    await deleteUploadedFile(row.id);
  }
}

/** Apply a DCAT feed tombstone: delete the dataset document + its distribution files. */
export async function deleteDcatEntity(dataSourceIds: string[], entityIri: string): Promise<void> {
  if (dataSourceIds.length === 0) return;
  const deleted = await db
    .delete(sourceDocument)
    .where(
      and(
        inArray(sourceDocument.dataSourceId, dataSourceIds),
        eq(sourceDocument.externalId, entityIri),
      ),
    )
    .returning(deletedDocReturning);
  await recordDeletes(deleted);
  await deleteDcatDistributionChildren(dataSourceIds, [entityIri]);
}

/**
 * Snapshot-mode prune: a dataset absent from a fully-fetched catalog was
 * removed upstream (same trust model as the sitemap prune; never called
 * after a 304 or a feed run).
 */
export async function pruneDcatDocumentsNotSeenInRun(
  dataSourceIds: string[],
  crawlRunId: string,
): Promise<number> {
  if (dataSourceIds.length === 0) return 0;
  const deleted = await db
    .delete(sourceDocument)
    .where(
      and(
        inArray(sourceDocument.dataSourceId, dataSourceIds),
        eq(sourceDocument.kind, "feed_entry"),
        sql`${sourceDocument.metadata}->>'provider' = ${DCAT_PROVIDER}`,
        sql`${sourceDocument.lastSeenCrawlRunId} IS DISTINCT FROM ${crawlRunId}::uuid`,
      ),
    )
    .returning(deletedDocReturning);
  await recordDeletes(deleted);
  await deleteDcatDistributionChildren(
    dataSourceIds,
    deleted.map((d) => d.externalId),
  );
  return deleted.length;
}

export async function pruneSourceDocumentsNotInSitemap(
  dataSourceIds: string[],
  sitemapUrls: string[],
): Promise<number> {
  if (dataSourceIds.length === 0 || sitemapUrls.length === 0) return 0;

  const deleted = await db.transaction(async (tx) => {
    await tx.execute(sql`CREATE TEMP TABLE _sitemap_urls (url text NOT NULL) ON COMMIT DROP`);

    const batchSize = 500;
    for (let i = 0; i < sitemapUrls.length; i += batchSize) {
      const batch = sitemapUrls.slice(i, i + batchSize);
      const values = sql.join(
        batch.map((u) => sql`(${u})`),
        sql`,`,
      );
      await tx.execute(sql`INSERT INTO _sitemap_urls (url) VALUES ${values}`);
    }

    return tx
      .delete(sourceDocument)
      .where(
        and(
          inArray(sourceDocument.dataSourceId, dataSourceIds),
          inArray(sourceDocument.kind, ["web_page", "e_service"]),
          sql`NOT EXISTS (SELECT 1 FROM _sitemap_urls su WHERE su.url = ${sourceDocument.externalId})`,
        ),
      )
      .returning(deletedDocReturning);
  });
  await recordDeletes(deleted);

  return deleted.length;
}
