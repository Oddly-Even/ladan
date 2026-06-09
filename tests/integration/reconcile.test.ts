/**
 * Reconcile worker algorithm: materialize a Tier-2 derived table from Tier-1 +
 * membership, and drop it when the desired set empties. Seeds chunks + cache
 * rows directly (no real embedder) and drives `reconcileTuple` synchronously.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chunk, dataSource, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import {
  derivedTableName,
  embeddingInputHash,
  putCachedEmbeddings,
  tableExists,
  type DerivedKey,
} from "@/lib/db/chunk-embedding-tables";
import { reconcileTuple } from "@/lib/reconcile/reconcile-tuple";
import { closeQueueConnections } from "@/lib/queue/queues";
import { closeReconcileQueueConnections } from "@/lib/queue/reconcile-queue";

const DIM = 3;

afterAll(async () => {
  await closeQueueConnections();
  await closeReconcileQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
});

async function seed() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "reconcile-cred",
    apiKey: "sk-test-reconcile-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "reconcile-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const col = await createCollection({
    slug: "reconcile-col",
    name: "Reconcile",
    embeddingModelId: model.id,
  });
  const { source } = await createCrawlSourceForCollection(col.slug, {
    url: "https://example.test/",
    crawlType: "crawl",
    depth: 0,
  });
  const [ds] = await db
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(eq(dataSource.crawlSourceId, source.id))
    .limit(1);
  if (!ds) throw new Error("expected web data_source");

  const [p] = await db
    .insert(sourceDocument)
    .values({
      collectionId: col.id,
      dataSourceId: ds.id,
      kind: "web_page",
      status: "ready",
      externalId: "https://example.test/a",
      uri: "https://example.test/a",
      title: "A",
      rawText: "hello world",
      contentHash: Buffer.from("a"),
      embeddingModelId: model.id,
      fetchedAt: new Date(),
      effectiveDate: new Date(),
    })
    .returning({ id: sourceDocument.id });
  const [ch] = await db
    .insert(chunk)
    .values({
      sourceDocumentId: p!.id,
      embeddingModelId: model.id,
      chunkNo: 0,
      text: "hello world",
    })
    .returning({ id: chunk.id });
  await putCachedEmbeddings(model.seq, [
    {
      contentHash: embeddingInputHash(model.passagePrefix, "hello world"),
      embedding: [1, 0, 0],
      dim: DIM,
    },
  ]);

  const key: DerivedKey = {
    collectionId: col.id,
    modelKey: model.seq,
    dim: DIM,
    type: "web_page",
  };
  return { col, model, source, dataSourceId: ds.id, chunkId: ch!.id, key };
}

describe("reconcileTuple", () => {
  it("materializes the derived table from the cache, then drops it when empty", async () => {
    const { chunkId, key } = await seed();

    await reconcileTuple(key);
    const name = derivedTableName(key);
    expect(await tableExists(name)).toBe(true);
    const rows = await db.execute(sql`SELECT chunk_id FROM ${sql.raw(`"${name}"`)}`);
    expect(rows.length).toBe(1);
    expect((rows[0] as { chunk_id: string }).chunk_id).toBe(chunkId);

    // Remove the chunk → desired set empties → table is dropped.
    await db.delete(chunk).where(eq(chunk.id, chunkId));
    await reconcileTuple(key);
    expect(await tableExists(name)).toBe(false);
  });

  it("deletes rows whose document left the collection but keeps the rest", async () => {
    const { key, model, dataSourceId } = await seed();
    // Add a second page+chunk in the same collection/source.
    const [p2] = await db
      .insert(sourceDocument)
      .values({
        collectionId: key.collectionId,
        dataSourceId,
        kind: "web_page",
        status: "ready",
        externalId: "https://example.test/b",
        uri: "https://example.test/b",
        title: "B",
        rawText: "second",
        contentHash: Buffer.from("b"),
        embeddingModelId: model.id,
        fetchedAt: new Date(),
        effectiveDate: new Date(),
      })
      .returning({ id: sourceDocument.id });
    const [ch2] = await db
      .insert(chunk)
      .values({ sourceDocumentId: p2!.id, embeddingModelId: model.id, chunkNo: 0, text: "second" })
      .returning({ id: chunk.id });
    await putCachedEmbeddings(model.seq, [
      {
        contentHash: embeddingInputHash(model.passagePrefix, "second"),
        embedding: [0, 1, 0],
        dim: DIM,
      },
    ]);

    await reconcileTuple(key);
    const name = derivedTableName(key);
    let rows = await db.execute(sql`SELECT chunk_id FROM ${sql.raw(`"${name}"`)}`);
    expect(rows.length).toBe(2);

    // Delete document B → reconcile removes only its chunk.
    await db.delete(sourceDocument).where(eq(sourceDocument.id, p2!.id));
    await reconcileTuple(key);
    rows = await db.execute(sql`SELECT chunk_id FROM ${sql.raw(`"${name}"`)}`);
    expect(rows.length).toBe(1);
    expect((rows[0] as { chunk_id: string }).chunk_id).not.toBe(ch2!.id);
  });
});
