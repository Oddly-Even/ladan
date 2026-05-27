import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { page, sourcePage } from "@/lib/db/schema";

export async function markSourcePage(
  crawlSourceId: string,
  pageId: string,
  crawlRunId: string,
): Promise<void> {
  await db
    .insert(sourcePage)
    .values({
      crawlSourceId,
      pageId,
      lastSeenRunId: crawlRunId,
    })
    .onConflictDoUpdate({
      target: [sourcePage.crawlSourceId, sourcePage.pageId],
      set: {
        lastSeenAt: new Date(),
        lastSeenRunId: crawlRunId,
      },
    });
}

export async function markSourcePageByUrl(
  crawlSourceId: string,
  url: string,
  crawlRunId: string,
): Promise<string | null> {
  const [row] = await db.select({ id: page.id }).from(page).where(eq(page.url, url)).limit(1);
  if (!row) return null;
  await markSourcePage(crawlSourceId, row.id, crawlRunId);
  return row.id;
}

export async function removeSourcePageByUrl(crawlSourceId: string, url: string): Promise<void> {
  await db.execute(sql`
    DELETE FROM source_page sp
    USING page p
    WHERE sp.page_id = p.id
      AND sp.crawl_source_id = ${crawlSourceId}::uuid
      AND p.url = ${url}
  `);
}

export async function pruneSourcePagesNotSeenInRun(
  crawlSourceId: string,
  crawlRunId: string,
): Promise<number> {
  const deleted = await db.execute<{ page_id: string }>(sql`
    DELETE FROM source_page sp
    USING page p
    WHERE sp.page_id = p.id
      AND sp.crawl_source_id = ${crawlSourceId}::uuid
      AND p.mime_type = 'text/html'
      AND (sp.last_seen_run_id IS DISTINCT FROM ${crawlRunId}::uuid)
    RETURNING sp.page_id::text
  `);
  await deleteOrphanPages();
  return deleted.length;
}

export async function pruneSourcePagesNotInSitemap(
  crawlSourceId: string,
  sitemapUrls: string[],
): Promise<number> {
  if (sitemapUrls.length === 0) return 0;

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

    return tx.execute<{ page_id: string }>(sql`
      DELETE FROM source_page sp
      USING page p
      WHERE sp.page_id = p.id
        AND sp.crawl_source_id = ${crawlSourceId}::uuid
        AND p.mime_type = 'text/html'
        AND NOT EXISTS (SELECT 1 FROM _sitemap_urls su WHERE su.url = p.url)
      RETURNING sp.page_id::text
    `);
  });

  await deleteOrphanPages();
  return deleted.length;
}

export async function deleteOrphanPages(): Promise<void> {
  await db.execute(sql`
    DELETE FROM page p
    WHERE NOT EXISTS (
      SELECT 1
      FROM source_page sp
      WHERE sp.page_id = p.id
    )
  `);
}
