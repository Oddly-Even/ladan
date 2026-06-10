/**
 * Tier-1 `embedding_cache` orphan purge (`purgeOrphanedEmbeddingCache`):
 *
 *   1. Rows still referenced by a chunk are kept; unreferenced rows older than
 *      the grace window are deleted; young unreferenced rows are kept.
 *   2. Rows under an unregistered `model_key` (model hard-deleted) are purged.
 *   3. End-to-end with per-page delete: erasing a crawled page makes its cached
 *      vector purgeable — the GDPR erasure chain reaches Tier 1.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  chunk,
  collection,
  dataSource,
  embeddingCache,
  embeddingModel,
  sourceDocument,
} from "@/lib/db/schema";
import { embeddingInputHash, putCachedEmbeddings } from "@/lib/db/chunk-embedding-tables";
import { purgeOrphanedEmbeddingCache } from "@/lib/reconcile/purge-embedding-cache";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection, deleteCrawledPage } from "@/lib/sources/crawl-sources";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 8;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, audit_log RESTART IDENTITY CASCADE`,
  );
});

async function bootstrap(slug: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({
    slug,
    name: `Collection ${slug}`,
    embeddingModelId: model.id,
  });
  const [row] = await db
    .select({
      id: embeddingModel.id,
      seq: embeddingModel.seq,
      passagePrefix: embeddingModel.passagePrefix,
    })
    .from(embeddingModel)
    .where(sql`${embeddingModel.id} = ${model.id}::uuid`);
  if (!row) throw new Error("test setup: model missing");
  return { slug: c.slug, model: row };
}

function vec(seed: number): number[] {
  return Array.from({ length: DIM }, (_, i) => (i === 0 ? seed : 0));
}

async function backdateCacheRows(hours: number): Promise<void> {
  await db.execute(
    sql`UPDATE embedding_cache SET created_at = now() - make_interval(hours => ${hours})`,
  );
}

async function cacheCount(): Promise<number> {
  const [row] = await db.select({ count: sql<number>`COUNT(*)::int` }).from(embeddingCache);
  return row?.count ?? 0;
}

async function seedChunkWithCache(
  slug: string,
  model: { id: string; seq: number; passagePrefix: string },
  url: string,
  text: string,
): Promise<void> {
  const [ds] = await db
    .select({ id: dataSource.id, collectionId: dataSource.collectionId })
    .from(dataSource)
    .innerJoin(collection, sql`${collection.id} = ${dataSource.collectionId}`)
    .where(sql`${collection.slug} = ${slug}`)
    .limit(1);
  if (!ds) throw new Error("test setup: data_source missing");
  const [doc] = await db
    .insert(sourceDocument)
    .values({
      collectionId: ds.collectionId,
      dataSourceId: ds.id,
      kind: "web_page",
      externalId: url,
      uri: url,
      contentHash: Buffer.from(text),
      title: url,
      rawText: text,
      embeddingModelId: model.id,
      fetchedAt: new Date(),
      effectiveDate: new Date(),
    })
    .returning({ id: sourceDocument.id });
  if (!doc) throw new Error("test setup: doc insert failed");
  await db.insert(chunk).values({
    sourceDocumentId: doc.id,
    embeddingModelId: model.id,
    chunkNo: 0,
    text,
  });
  await putCachedEmbeddings(model.seq, [
    { contentHash: embeddingInputHash(model.passagePrefix, text), embedding: vec(1), dim: DIM },
  ]);
}

describe("purgeOrphanedEmbeddingCache", () => {
  it("keeps referenced rows, purges old orphans, keeps young orphans", async () => {
    const { slug, model } = await bootstrap("cache-purge");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://example.com",
      crawlType: "crawl",
      depth: 1,
    });
    void source;

    await seedChunkWithCache(slug, model, "https://example.com/kvar", "still referenced text");
    // Orphan: cached but no chunk hashes to it.
    await putCachedEmbeddings(model.seq, [
      {
        contentHash: embeddingInputHash(model.passagePrefix, "deleted long ago"),
        embedding: vec(2),
        dim: DIM,
      },
    ]);
    // Everything seeded so far is "old".
    await backdateCacheRows(72);
    // Young orphan: inside the grace window.
    await putCachedEmbeddings(model.seq, [
      {
        contentHash: embeddingInputHash(model.passagePrefix, "in-flight ingest"),
        embedding: vec(3),
        dim: DIM,
      },
    ]);

    await expect(cacheCount()).resolves.toBe(3);
    const result = await purgeOrphanedEmbeddingCache({ minAgeHours: 48 });
    expect(result.deletedUnreferenced).toBe(1);
    expect(result.deletedDeadModels).toBe(0);
    await expect(cacheCount()).resolves.toBe(2);

    // The referenced row survived.
    const [kept] = await db
      .select({ contentHash: embeddingCache.contentHash })
      .from(embeddingCache)
      .where(
        sql`${embeddingCache.contentHash} = ${embeddingInputHash(model.passagePrefix, "still referenced text")}`,
      );
    expect(kept).toBeDefined();
  });

  it("purges rows whose model_key no longer names a registered model", async () => {
    await bootstrap("cache-purge-dead");
    const deadKey = 999_999;
    await putCachedEmbeddings(deadKey, [
      { contentHash: Buffer.alloc(32, 1), embedding: vec(4), dim: DIM },
    ]);
    await backdateCacheRows(72);

    const result = await purgeOrphanedEmbeddingCache({ minAgeHours: 48 });
    expect(result.deletedDeadModels).toBe(1);
    await expect(cacheCount()).resolves.toBe(0);
  });

  it("erasing a crawled page makes its cached vector purgeable end-to-end", async () => {
    const { slug, model } = await bootstrap("cache-purge-e2e");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://example.com",
      crawlType: "crawl",
      depth: 1,
    });
    const url = "https://example.com/personuppgifter";
    await seedChunkWithCache(slug, model, url, "unique personal text on this page only");
    await backdateCacheRows(72);

    // Before erasure the row is referenced — the purge keeps it.
    const before = await purgeOrphanedEmbeddingCache({ minAgeHours: 48 });
    expect(before.deletedUnreferenced).toBe(0);
    await expect(cacheCount()).resolves.toBe(1);

    const deletion = await deleteCrawledPage(source.id, url, { excludeFromFutureCrawls: true });
    expect(deletion.kind).toBe("deleted");

    const after = await purgeOrphanedEmbeddingCache({ minAgeHours: 48 });
    expect(after.deletedUnreferenced).toBe(1);
    await expect(cacheCount()).resolves.toBe(0);
  });
});
