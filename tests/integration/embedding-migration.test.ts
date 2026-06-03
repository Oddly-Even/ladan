/**
 * Embedding-model migration engine: re-embed a collection's chunks under a new
 * model into its own Tier-2 tables while the old model still serves, then cut
 * over atomically and (separately) clean up the old model. Also asserts the
 * reconcile membership gate — a `building`/`retained` model's tables survive,
 * a non-member model's table is dropped.
 *
 * Drives the engine + `reconcileTuple` synchronously (no queue/worker) with a
 * deterministic embedder.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  chunk,
  collection,
  collectionEmbeddingModel,
  dataSource,
  sourceDocument,
} from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel, getEmbeddingModelUsage } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import {
  derivedTableName,
  embeddingInputHash,
  putCachedEmbeddings,
  tableExists,
  PAGE_TYPES,
  type DerivedKey,
} from "@/lib/db/chunk-embedding-tables";
import { reconcileTuple } from "@/lib/reconcile/reconcile-tuple";
import {
  backfillCollection,
  beginCollectionMigration,
  cleanupRetainedModel,
  countCollectionChunks,
  cutoverCollection,
  loadEmbeddingModelRow,
  verifyCollectionReady,
} from "@/lib/migrate/engine";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { closeQueueConnections } from "@/lib/queue/queues";
import { closeReconcileQueueConnections } from "@/lib/queue/reconcile-queue";
import { closeMigrateQueueConnections } from "@/lib/queue/migrate-queue";

const DIM = 8;
const embedderFactory = async () => deterministicEmbedder(DIM);

afterAll(async () => {
  await closeQueueConnections();
  await closeReconcileQueueConnections();
  await closeMigrateQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, collection_embedding_model, model_migration, model_migration_collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, uploaded_file, usage_event RESTART IDENTITY CASCADE`,
  );
});

async function reconcileAllTypes(collectionId: string, modelKey: number, dim: number) {
  for (const type of PAGE_TYPES) {
    await reconcileTuple({ collectionId, type, modelKey, dim });
  }
}

async function seed() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "migrate-cred",
    apiKey: "sk-test-migrate-XXXX",
  });
  const modelA = await createEmbeddingModel({
    name: "model-a",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const modelB = await createEmbeddingModel({
    name: "model-b",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-large",
    dim: DIM,
  });
  const col = await createCollection({
    slug: "migrate-col",
    name: "Migrate",
    embeddingModelId: modelA.id,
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

  // One ready web page with one chunk under model A + its cached vector.
  const [doc] = await db
    .insert(sourceDocument)
    .values({
      collectionId: col.id,
      dataSourceId: ds!.id,
      kind: "web_page",
      externalId: "https://example.test/a",
      uri: "https://example.test/a",
      title: "A",
      rawText: "hello world",
      contentHash: Buffer.from("a"),
      embeddingModelId: modelA.id,
      fetchedAt: new Date(),
      effectiveDate: new Date(),
    })
    .returning({ id: sourceDocument.id });
  await db.insert(chunk).values({
    sourceDocumentId: doc!.id,
    embeddingModelId: modelA.id,
    chunkNo: 0,
    text: "hello world",
  });
  await putCachedEmbeddings(modelA.seq, [
    {
      contentHash: embeddingInputHash(modelA.passagePrefix, "hello world"),
      embedding: [1, 0, 0, 0, 0, 0, 0, 0],
      dim: DIM,
    },
  ]);

  // Materialize model A's Tier-2 table (the live, searched state).
  await reconcileAllTypes(col.id, modelA.seq, DIM);

  return { col, modelA, modelB };
}

describe("embedding-model migration", () => {
  it("re-embeds, builds B's tables alongside A, cuts over, then cleans up A", async () => {
    const { col, modelA, modelB } = await seed();
    const aKey: DerivedKey = {
      collectionId: col.id,
      modelKey: modelA.seq,
      dim: DIM,
      type: "web_page",
    };
    const bKey: DerivedKey = {
      collectionId: col.id,
      modelKey: modelB.seq,
      dim: DIM,
      type: "web_page",
    };
    expect(await tableExists(derivedTableName(aKey))).toBe(true);

    const a = await loadEmbeddingModelRow(modelA.id);
    const b = await loadEmbeddingModelRow(modelB.id);

    // --- begin: B becomes a `building` member -----------------------------
    await beginCollectionMigration(col.id, modelB.id);
    const [building] = await db
      .select({ role: collectionEmbeddingModel.role })
      .from(collectionEmbeddingModel)
      .where(
        and(
          eq(collectionEmbeddingModel.collectionId, col.id),
          eq(collectionEmbeddingModel.embeddingModelId, modelB.id),
        ),
      );
    expect(building?.role).toBe("building");

    // --- backfill: B chunks copied + B vectors cached ---------------------
    const embedded = await backfillCollection(col.id, a, b, {
      embeddingModelFactory: embedderFactory,
    });
    expect(embedded).toBe(1);
    expect(await countCollectionChunks(col.id, modelB.id)).toBe(1);

    // idempotent: re-running backfill does not duplicate chunks
    await backfillCollection(col.id, a, b, { embeddingModelFactory: embedderFactory });
    expect(await countCollectionChunks(col.id, modelB.id)).toBe(1);

    // --- reconcile B: its table builds and is NOT dropped (building member);
    //     A's table is untouched (still active) -----------------------------
    await reconcileAllTypes(col.id, modelB.seq, DIM);
    expect(await tableExists(derivedTableName(bKey))).toBe(true);
    expect(await tableExists(derivedTableName(aKey))).toBe(true);
    expect(await verifyCollectionReady(col.id, b)).toBe(true);

    // --- cutover: pin + membership + stamps flip atomically ---------------
    await cutoverCollection(col.id, modelA.id, modelB.id);
    const [pinned] = await db
      .select({ id: collection.embeddingModelId })
      .from(collection)
      .where(eq(collection.id, col.id));
    expect(pinned?.id).toBe(modelB.id);

    const roles = await db
      .select({
        modelId: collectionEmbeddingModel.embeddingModelId,
        role: collectionEmbeddingModel.role,
      })
      .from(collectionEmbeddingModel)
      .where(eq(collectionEmbeddingModel.collectionId, col.id));
    expect(roles.find((r) => r.modelId === modelB.id)?.role).toBe("active");
    expect(roles.find((r) => r.modelId === modelA.id)?.role).toBe("retained");

    const [stamp] = await db
      .select({ id: sourceDocument.embeddingModelId })
      .from(sourceDocument)
      .where(eq(sourceDocument.collectionId, col.id));
    expect(stamp?.id).toBe(modelB.id);

    // A is retained, so reconciling its tuple keeps the table (rollback path).
    await reconcileAllTypes(col.id, modelA.seq, DIM);
    expect(await tableExists(derivedTableName(aKey))).toBe(true);

    // --- cleanup: A's footprint is dropped; A becomes deletable -----------
    await cleanupRetainedModel(col.id, a);
    expect(await tableExists(derivedTableName(aKey))).toBe(false);
    expect(await countCollectionChunks(col.id, modelA.id)).toBe(0);
    const usage = await getEmbeddingModelUsage(modelA.id);
    expect(usage.collectionCount).toBe(0);
  });

  it("drops a derived table once its model is no longer a member", async () => {
    const { col, modelA } = await seed();
    const aKey: DerivedKey = {
      collectionId: col.id,
      modelKey: modelA.seq,
      dim: DIM,
      type: "web_page",
    };
    expect(await tableExists(derivedTableName(aKey))).toBe(true);

    // Simulate the model losing membership (what cleanup does) and reconcile.
    await db
      .delete(collectionEmbeddingModel)
      .where(
        and(
          eq(collectionEmbeddingModel.collectionId, col.id),
          eq(collectionEmbeddingModel.embeddingModelId, modelA.id),
        ),
      );
    await reconcileTuple({
      collectionId: col.id,
      modelKey: modelA.seq,
      dim: DIM,
      type: "web_page",
    });
    expect(await tableExists(derivedTableName(aKey))).toBe(false);
  });
});
