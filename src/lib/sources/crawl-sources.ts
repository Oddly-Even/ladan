/**
 * Service layer for crawl_source. Each source belongs to a Collection via
 * `collection_source` (m:n). Phase 1 always inserts the link row when a
 * source is created from `/api/collections/:slug/sources` so the source is
 * always reachable from a Collection.
 *
 * When `updateIntervalMinutes` is set, a BullMQ repeatable job is
 * registered; when the source is deleted, the repeating job is cancelled.
 * `null` means manual-only — only the operator's `POST .../runs` produces
 * crawl_run rows.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  collection,
  collectionSource,
  crawlSource,
} from "@/lib/db/schema";
import { encryptString } from "@/lib/crypto/encryption";
import {
  cancelRepeating,
  scheduleRepeating,
} from "@/lib/queue/queues";
import type { CrawlSourceRow } from "@/lib/providers/types";

export type CreateCrawlSourceInput = {
  url: string;
  crawlType: "crawl" | "sitemap";
  depth: number;
  updateIntervalMinutes: number | null;
  httpAuth?: { user: string; password: string } | null;
};

export type CrawlSourcePublic = Omit<CrawlSourceRow, "httpAuthPassEncrypted">;

function toPublic(row: CrawlSourceRow): CrawlSourcePublic {
  const { httpAuthPassEncrypted: _drop, ...rest } = row;
  return rest;
}

async function loadCollectionBySlug(slug: string) {
  const [row] = await db
    .select({ id: collection.id })
    .from(collection)
    .where(eq(collection.slug, slug))
    .limit(1);
  return row ?? null;
}

export async function createCrawlSourceForCollection(
  collectionSlug: string,
  input: CreateCrawlSourceInput,
): Promise<CrawlSourcePublic> {
  const httpAuthUser = input.httpAuth?.user ?? null;
  const httpAuthPassEncrypted = input.httpAuth
    ? encryptString(input.httpAuth.password)
    : null;

  // Source + link insert must be atomic; otherwise a partial failure leaves
  // an orphan crawl_source with no collection_source row, which `processCrawlRun`
  // can't resolve (no embedding model to choose).
  const row = await db.transaction(async (tx) => {
    const [c] = await tx
      .select({ id: collection.id })
      .from(collection)
      .where(eq(collection.slug, collectionSlug))
      .limit(1);
    if (!c) throw new Error(`collection ${collectionSlug} not found`);

    const [inserted] = await tx
      .insert(crawlSource)
      .values({
        url: input.url,
        crawlType: input.crawlType,
        depth: input.depth,
        updateIntervalMinutes: input.updateIntervalMinutes,
        httpAuthUser,
        httpAuthPassEncrypted,
      })
      .returning();
    if (!inserted) throw new Error("insert returned no row");

    await tx.insert(collectionSource).values({
      collectionId: c.id,
      crawlSourceId: inserted.id,
    });

    return inserted;
  });

  // Scheduler write happens AFTER the DB commit — if the queue write fails,
  // the user can recover by calling delete-then-recreate. Doing it inside
  // the transaction would tie DB durability to Redis availability, which is
  // worse.
  if (input.updateIntervalMinutes != null) {
    await scheduleRepeating(row.id, input.updateIntervalMinutes);
  }

  return toPublic(row);
}

export async function listCrawlSourcesForCollection(
  collectionSlug: string,
): Promise<CrawlSourcePublic[]> {
  const c = await loadCollectionBySlug(collectionSlug);
  if (!c) return [];

  const rows = await db
    .select({ source: crawlSource })
    .from(collectionSource)
    .innerJoin(crawlSource, eq(crawlSource.id, collectionSource.crawlSourceId))
    .where(eq(collectionSource.collectionId, c.id));

  return rows.map((r) => toPublic(r.source));
}

export async function loadCrawlSourceInCollection(
  collectionSlug: string,
  sourceId: string,
): Promise<CrawlSourceRow | null> {
  const c = await loadCollectionBySlug(collectionSlug);
  if (!c) return null;

  const [row] = await db
    .select({ source: crawlSource })
    .from(collectionSource)
    .innerJoin(crawlSource, eq(crawlSource.id, collectionSource.crawlSourceId))
    .where(
      and(
        eq(collectionSource.collectionId, c.id),
        eq(collectionSource.crawlSourceId, sourceId),
      ),
    )
    .limit(1);

  return row?.source ?? null;
}

export async function deleteCrawlSource(id: string): Promise<boolean> {
  await cancelRepeating(id);
  const deleted = await db
    .delete(crawlSource)
    .where(eq(crawlSource.id, id))
    .returning({ id: crawlSource.id });
  return deleted.length > 0;
}
