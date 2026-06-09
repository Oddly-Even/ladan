/**
 * Reconcile worker algorithm: materialize a Tier-2 derived table from Tier-1 +
 * membership, and drop it when the desired set empties. Seeds chunks + cache
 * rows directly (no real embedder) and drives `reconcileTuple` synchronously.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chunk, dataSource, sourceDocument, uploadedFile } from "@/lib/db/schema";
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
import { closeReconcileQueueConnections, reconcileQueue } from "@/lib/queue/reconcile-queue";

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

  it("skips a cache-missing chunk and re-enqueues the tuple with a delay", async () => {
    const { key, model, dataSourceId, chunkId } = await seed();
    // A second ready page whose chunk has NO embedding_cache row.
    const [p2] = await db
      .insert(sourceDocument)
      .values({
        collectionId: key.collectionId,
        dataSourceId,
        kind: "web_page",
        status: "ready",
        externalId: "https://example.test/miss",
        uri: "https://example.test/miss",
        title: "Miss",
        rawText: "no cache row",
        contentHash: Buffer.from("m"),
        embeddingModelId: model.id,
        fetchedAt: new Date(),
        effectiveDate: new Date(),
      })
      .returning({ id: sourceDocument.id });
    const [chMiss] = await db
      .insert(chunk)
      .values({
        sourceDocumentId: p2!.id,
        embeddingModelId: model.id,
        chunkNo: 0,
        text: "no cache row",
      })
      .returning({ id: chunk.id });

    // Membership writes during seed() enqueue reconcile jobs of their own —
    // drain so the assertion below can only see the miss-path re-enqueue.
    await reconcileQueue().drain(true);
    await reconcileTuple(key);

    // The cached chunk materialized; the miss did not.
    const name = derivedTableName(key);
    const rows = await db.execute(sql`SELECT chunk_id FROM ${sql.raw(`"${name}"`)}`);
    const ids = (rows as unknown as { chunk_id: string }[]).map((r) => r.chunk_id);
    expect(ids).toContain(chunkId);
    expect(ids).not.toContain(chMiss!.id);

    // The tuple re-enqueued itself (deterministic jobId, delayed).
    const jobId = `recon-${key.collectionId}-${key.type}-${key.modelKey}-${key.dim}`;
    const job = await reconcileQueue().getJob(jobId);
    expect(job).toBeTruthy();
    await job!.remove();
  });

  it("does NOT re-enqueue when the only cache-missing rows are already materialized", async () => {
    const { key, model } = await seed();
    await reconcileTuple(key); // materializes the one chunk

    // Prune the Tier-1 row out from under it — the ce_* row already exists,
    // so the next reconcile has nothing to insert and must not loop forever.
    await db.execute(sql`DELETE FROM embedding_cache WHERE model_key = ${model.seq}`);
    await reconcileQueue().drain(true); // clear the seed/membership enqueues
    await reconcileTuple(key);

    const jobId = `recon-${key.collectionId}-${key.type}-${key.modelKey}-${key.dim}`;
    expect(await reconcileQueue().getJob(jobId)).toBeFalsy();
  });

  it("truncates a longer-than-dim cached vector to the tuple's dim (Matryoshka)", async () => {
    const { key, model, dataSourceId } = await seed();
    const [p2] = await db
      .insert(sourceDocument)
      .values({
        collectionId: key.collectionId,
        dataSourceId,
        kind: "web_page",
        status: "ready",
        externalId: "https://example.test/native",
        uri: "https://example.test/native",
        title: "Native",
        rawText: "native length",
        contentHash: Buffer.from("n"),
        embeddingModelId: model.id,
        fetchedAt: new Date(),
        effectiveDate: new Date(),
      })
      .returning({ id: sourceDocument.id });
    const [chNative] = await db
      .insert(chunk)
      .values({
        sourceDocumentId: p2!.id,
        embeddingModelId: model.id,
        chunkNo: 0,
        text: "native length",
      })
      .returning({ id: chunk.id });
    // Native vector longer than the tuple's dim (model emits 5, table stores 3).
    await putCachedEmbeddings(model.seq, [
      {
        contentHash: embeddingInputHash(model.passagePrefix, "native length"),
        embedding: [0.5, 0.25, 0.125, 0.9, 0.9],
        dim: 5,
      },
    ]);

    await reconcileTuple(key);

    const name = derivedTableName(key);
    const rows = await db.execute(
      sql`SELECT embedding::text AS v FROM ${sql.raw(`"${name}"`)} WHERE chunk_id = ${chNative!.id}::uuid`,
    );
    expect((rows[0] as { v: string }).v).toBe("[0.5,0.25,0.125]");
  });

  it("type 'file' unions uploaded-file chunks with file/manual_upload source documents", async () => {
    const { key, model, dataSourceId } = await seed();
    const fileKey: DerivedKey = { ...key, type: "file" };

    // Branch 1: a ready uploaded_file owning a chunk.
    const [uf] = await db
      .insert(uploadedFile)
      .values({
        collectionId: key.collectionId,
        name: "doc.txt",
        mimeType: "text/plain",
        sizeBytes: 10,
        status: "ready",
        embeddingModelId: model.id,
        storageKey: "test/doc.txt",
      })
      .returning({ id: uploadedFile.id });
    const [chFile] = await db
      .insert(chunk)
      .values({ uploadedFileId: uf!.id, embeddingModelId: model.id, chunkNo: 0, text: "from file" })
      .returning({ id: chunk.id });

    // Branch 2: a source_document of kind 'file' owning a chunk.
    const [sdFile] = await db
      .insert(sourceDocument)
      .values({
        collectionId: key.collectionId,
        dataSourceId,
        kind: "file",
        status: "ready",
        externalId: "https://example.test/file.pdf",
        uri: "https://example.test/file.pdf",
        title: "Crawled file",
        rawText: "from crawled file",
        contentHash: Buffer.from("f"),
        embeddingModelId: model.id,
        fetchedAt: new Date(),
        effectiveDate: new Date(),
      })
      .returning({ id: sourceDocument.id });
    const [chSdFile] = await db
      .insert(chunk)
      .values({
        sourceDocumentId: sdFile!.id,
        embeddingModelId: model.id,
        chunkNo: 0,
        text: "from crawled file",
      })
      .returning({ id: chunk.id });

    await putCachedEmbeddings(model.seq, [
      {
        contentHash: embeddingInputHash(model.passagePrefix, "from file"),
        embedding: [0, 0, 1],
        dim: DIM,
      },
      {
        contentHash: embeddingInputHash(model.passagePrefix, "from crawled file"),
        embedding: [0, 1, 1],
        dim: DIM,
      },
    ]);

    await reconcileTuple(fileKey);

    const name = derivedTableName(fileKey);
    const rows = await db.execute(sql`SELECT chunk_id FROM ${sql.raw(`"${name}"`)}`);
    const ids = (rows as unknown as { chunk_id: string }[]).map((r) => r.chunk_id);
    expect(ids.toSorted()).toEqual([chFile!.id, chSdFile!.id].toSorted());
  });
});
