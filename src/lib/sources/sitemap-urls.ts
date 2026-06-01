/**
 * Persistence for a sitemap crawl's in-scope URL set (`sitemap_url`).
 *
 * The crawl already loads + scopes the sitemap each run; storing the resulting
 * URLs lets the add-source dialog answer "how many sitemap URLs fall under this
 * sub-scope prefix?" with an instant indexed prefix-count, instead of
 * re-fetching the entire site sitemap synchronously in the request.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { sitemapUrl } from "@/lib/db/schema";

const INSERT_CHUNK = 1000;

/**
 * Replace a source's stored sitemap URLs with `urls` in one transaction. Called
 * on every sitemap load (including the unchanged short-circuit) so the set
 * stays fresh.
 */
export async function replaceSitemapUrls(crawlSourceId: string, urls: string[]): Promise<void> {
  const unique = [...new Set(urls)];
  await db.transaction(async (tx) => {
    await tx.delete(sitemapUrl).where(eq(sitemapUrl.crawlSourceId, crawlSourceId));
    for (let i = 0; i < unique.length; i += INSERT_CHUNK) {
      const slice = unique.slice(i, i + INSERT_CHUNK);
      await tx.insert(sitemapUrl).values(slice.map((url) => ({ crawlSourceId, url })));
    }
  });
}

/**
 * Count this source's stored sitemap URLs total and under `prefix` (exact or a
 * `/`-descendant). `total` distinguishes "nothing stored yet" (the source
 * hasn't run with persistence) from "stored, but zero under the prefix".
 */
export async function countSitemapUrlsUnderPrefix(
  crawlSourceId: string,
  prefix: string,
): Promise<{ total: number; underPrefix: number }> {
  const [row] = await db
    .select({
      total: sql<number>`count(*)::int`,
      underPrefix: sql<number>`count(*) FILTER (WHERE ${sitemapUrl.url} = ${prefix} OR ${sitemapUrl.url} LIKE ${prefix + "/%"})::int`,
    })
    .from(sitemapUrl)
    .where(eq(sitemapUrl.crawlSourceId, crawlSourceId));
  return { total: row?.total ?? 0, underPrefix: row?.underPrefix ?? 0 };
}
