/**
 * `GET /api/sources/search?q=&collectionSlug=` — operator-only typeahead for
 * the "Add source" dialog. Returns existing crawl_sources whose URL contains
 * `q` AND are candidates for linking from `collectionSlug`:
 *  - orphan sources (no collection_source link yet) — always candidates
 *  - sources linked to any collection sharing the target's embedding model
 *
 * The embedding-model constraint matters because the dedup probe in
 * `createCrawlSourceForCollection` keys on it; if it doesn't match, picking
 * the suggestion would silently create a new row.
 */
import { NextResponse } from "next/server";
import { and, desc, eq, exists, ilike, not, or } from "drizzle-orm";
import { requireSessionApi } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { collection, collectionSource, crawlSource } from "@/lib/db/schema";

export const dynamic = "force-dynamic";

const LIMIT = 10;

export async function GET(request: Request) {
  const { denied } = await requireSessionApi();
  if (denied) return denied;

  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim();
  const collectionSlug = url.searchParams.get("collectionSlug") ?? "";

  // Standalone mode (operator on /sources): no collection scope. Return
  // every orphan source matching `q` plus all linked sources regardless of
  // model — the operator decides what to do with them.
  if (!collectionSlug) {
    const rows = await db
      .select({
        id: crawlSource.id,
        url: crawlSource.url,
        crawlType: crawlSource.crawlType,
        depth: crawlSource.depth,
        httpAuthUser: crawlSource.httpAuthUser,
      })
      .from(crawlSource)
      .where(ilike(crawlSource.url, `%${q}%`))
      .orderBy(desc(crawlSource.createdAt))
      .limit(LIMIT);
    return NextResponse.json({
      items: rows.map((r) => ({
        id: r.id,
        url: r.url,
        crawlType: r.crawlType,
        depth: r.depth,
        hasBasicAuth: !!r.httpAuthUser,
        linkedHere: false,
      })),
    });
  }

  const [target] = await db
    .select({ id: collection.id, embeddingModelId: collection.embeddingModelId })
    .from(collection)
    .where(eq(collection.slug, collectionSlug))
    .limit(1);
  if (!target) return NextResponse.json({ items: [] });

  // Either: linked to some collection with the same embedding model, OR
  // orphan (no collection_source link at all). EXISTS / NOT EXISTS subqueries
  // keep this to a single statement; the OR sits in WHERE.
  const linkedToSameModel = exists(
    db
      .select({ one: collectionSource.crawlSourceId })
      .from(collectionSource)
      .innerJoin(collection, eq(collection.id, collectionSource.collectionId))
      .where(
        and(
          eq(collectionSource.crawlSourceId, crawlSource.id),
          eq(collection.embeddingModelId, target.embeddingModelId),
        ),
      ),
  );
  const isOrphan = not(
    exists(
      db
        .select({ one: collectionSource.crawlSourceId })
        .from(collectionSource)
        .where(eq(collectionSource.crawlSourceId, crawlSource.id)),
    ),
  );

  const rows = await db
    .select({
      id: crawlSource.id,
      url: crawlSource.url,
      crawlType: crawlSource.crawlType,
      depth: crawlSource.depth,
      httpAuthUser: crawlSource.httpAuthUser,
    })
    .from(crawlSource)
    .where(and(ilike(crawlSource.url, `%${q}%`), or(linkedToSameModel, isOrphan)))
    .orderBy(desc(crawlSource.createdAt))
    .limit(LIMIT);

  // Sources already linked to this collection are included but flagged. The
  // create call is idempotent (dedup probe re-uses the row), so picking one
  // is harmless — surfacing them is more useful than hiding them, since the
  // operator can see "this URL is already here" instead of typing it again.
  const linkedIds = await db
    .select({ id: collectionSource.crawlSourceId })
    .from(collectionSource)
    .where(eq(collectionSource.collectionId, target.id));
  const linkedSet = new Set(linkedIds.map((r) => r.id));

  return NextResponse.json({
    items: rows.map((r) => ({
      id: r.id,
      url: r.url,
      crawlType: r.crawlType,
      depth: r.depth,
      hasBasicAuth: !!r.httpAuthUser,
      linkedHere: linkedSet.has(r.id),
    })),
  });
}
