import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { sourceDocument } from "@/lib/db/schema";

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

export async function removeSourceDocumentByUrl(dataSourceId: string, url: string): Promise<void> {
  await db
    .delete(sourceDocument)
    .where(and(eq(sourceDocument.dataSourceId, dataSourceId), eq(sourceDocument.externalId, url)));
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
    .returning({ id: sourceDocument.id });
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
      .returning({ id: sourceDocument.id });
  });

  return deleted.length;
}
