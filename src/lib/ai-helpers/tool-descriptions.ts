/**
 * Collection grounding context for the AI helpers (the audience-metadata
 * draft generator). The endpoint tool-description generators died with the
 * template generation — what remains is the shared collection-context loader.
 */
import { eq, inArray, or, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, collectionSource, crawlSource } from "@/lib/db/schema";

const MAX_CONTEXT_COLLECTIONS = 8;
const MAX_CONTEXT_SOURCE_ROWS = 40;
const MAX_CONTEXT_SOURCE_URLS_PER_COLLECTION = 5;
const MAX_CONTEXT_SOURCE_URL_CHARS = 180;

export type PendingCollectionContext = {
  slug: string;
  name: string;
  sourceUrl?: string;
  crawlType?: "crawl" | "sitemap" | "open_eplatform" | "feed" | "dcat";
};

export type CollectionContext = {
  slug: string;
  name: string;
  crawlTypes: string[];
  sourceUrls: string[];
};

/**
 * Resolve `refs` (collection ids or slugs) plus any prospective `pending`
 * collections into grounding context: name, crawl types, and a few source
 * URLs each.
 */
export async function loadCollectionContexts(
  refs: string[],
  pending: PendingCollectionContext[] = [],
): Promise<CollectionContext[]> {
  const pendingBySlug = new Map(pending.map((p) => [p.slug, p]));
  const out = new Map<string, CollectionContext>();
  for (const p of pending.slice(0, MAX_CONTEXT_COLLECTIONS)) {
    out.set(p.slug, {
      slug: p.slug,
      name: p.name,
      crawlTypes: p.crawlType ? [p.crawlType] : [],
      sourceUrls: p.sourceUrl ? [trimContextUrl(p.sourceUrl)] : [],
    });
  }
  const lookup = refs.filter((ref) => !pendingBySlug.has(ref)).slice(0, MAX_CONTEXT_COLLECTIONS);
  if (lookup.length === 0) return [...out.values()];

  const uuidRefs = lookup.filter((ref) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(ref));
  const slugRefs = lookup.filter((ref) => !uuidRefs.includes(ref));
  const filters: SQL[] = [
    uuidRefs.length ? inArray(collection.id, uuidRefs) : undefined,
    slugRefs.length ? inArray(collection.slug, slugRefs) : undefined,
  ].filter((v): v is SQL => Boolean(v));
  if (filters.length === 0) return [...out.values()];

  const rows = await db
    .select({
      slug: collection.slug,
      name: collection.name,
      crawlType: crawlSource.crawlType,
      sourceUrl: crawlSource.url,
    })
    .from(collection)
    .leftJoin(collectionSource, eq(collectionSource.collectionId, collection.id))
    .leftJoin(crawlSource, eq(crawlSource.id, collectionSource.crawlSourceId))
    .where(filters.length === 1 ? filters[0]! : or(...filters))
    .limit(MAX_CONTEXT_SOURCE_ROWS);

  for (const row of rows) {
    const existing =
      out.get(row.slug) ??
      ({
        slug: row.slug,
        name: row.name,
        crawlTypes: [],
        sourceUrls: [],
      } satisfies CollectionContext);
    if (row.crawlType && !existing.crawlTypes.includes(row.crawlType)) {
      existing.crawlTypes.push(row.crawlType);
    }
    const sourceUrl = row.sourceUrl ? trimContextUrl(row.sourceUrl) : null;
    if (
      sourceUrl &&
      existing.sourceUrls.length < MAX_CONTEXT_SOURCE_URLS_PER_COLLECTION &&
      !existing.sourceUrls.includes(sourceUrl)
    ) {
      existing.sourceUrls.push(sourceUrl);
    }
    out.set(row.slug, existing);
  }
  return [...out.values()];
}

function trimContextUrl(url: string): string {
  return url.length > MAX_CONTEXT_SOURCE_URL_CHARS
    ? `${url.slice(0, MAX_CONTEXT_SOURCE_URL_CHARS - 3)}...`
    : url;
}
