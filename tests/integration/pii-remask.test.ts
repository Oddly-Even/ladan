/**
 * Retroactive PII remask (`remaskDocuments` / the `pii-remask` job):
 *
 *   1. Stale rows (pii_mask_config from another setting) are reworked; current
 *      rows are not candidates at all.
 *   2. A stale crawled page is re-chunked from the new mask (chunks rewritten,
 *      masked_text + config stamped).
 *   3. A stale push document flips to `pending` so the drain job rebuilds it.
 *   4. A stale file document gets masked_text + config only (chunks refresh on
 *      re-ingest) and counts as maskedOnly.
 *   5. `countStaleMaskRows` backs the dashboard panel.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chunk, collection, dataSource, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { upsertPushDocumentRaw } from "@/lib/data-sources/documents";
import { countStaleMaskRows, remaskDocuments } from "@/lib/pii/remask";
import { maskConfigKey, PII_MASK_TOKENS } from "@/lib/pii/scan";
import { invalidatePiiSafeSetCache } from "@/lib/pii/safe-list";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 1536;
const PII_TEXT = "Sökanden 19121212-1212 nås på tolvan@example.se.";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, pii_safe_value, audit_log RESTART IDENTITY CASCADE`,
  );
  // Masking consults the safe list — see the matching note in pii-scan.test.ts.
  invalidatePiiSafeSetCache();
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
    .select({ id: collection.id, embeddingModelId: collection.embeddingModelId })
    .from(collection)
    .where(eq(collection.slug, c.slug))
    .limit(1);
  if (!row) throw new Error("test setup: collection missing");
  return { slug: c.slug, collectionId: row.id, embeddingModelId: row.embeddingModelId };
}

/** Seed a doc the way an OLD config (no masking) would have left it. */
async function seedStaleDoc(args: {
  collectionId: string;
  embeddingModelId: string;
  kind: "web_page" | "file";
  dataSourceKind: "web" | "push";
  externalId: string;
  withChunk?: boolean;
  /** Defaults to "" (the "masking off" era); pass null for pre-masking rows. */
  staleConfig?: string | null;
}) {
  const [ds] = await db
    .insert(dataSource)
    .values({
      collectionId: args.collectionId,
      kind: args.dataSourceKind,
      name: args.externalId,
      slug: args.externalId,
    })
    .returning({ id: dataSource.id });
  if (!ds) throw new Error("test setup: data_source insert failed");
  const [doc] = await db
    .insert(sourceDocument)
    .values({
      collectionId: args.collectionId,
      dataSourceId: ds.id,
      kind: args.kind,
      externalId: args.externalId,
      uri: args.externalId,
      title: "Handling",
      rawText: PII_TEXT,
      maskedText: null,
      piiMaskConfig: args.staleConfig === undefined ? "" : args.staleConfig,
      contentHash: Buffer.from("v1"),
      status: "ready",
      embeddingModelId: args.embeddingModelId,
      fetchedAt: new Date(),
      effectiveDate: new Date(),
    })
    .returning({ id: sourceDocument.id });
  if (!doc) throw new Error("test setup: doc insert failed");
  if (args.withChunk) {
    await db.insert(chunk).values({
      sourceDocumentId: doc.id,
      embeddingModelId: args.embeddingModelId,
      chunkNo: 0,
      text: PII_TEXT,
    });
  }
  return doc.id;
}

const deps = { embeddingModelFactory: () => deterministicEmbedder(DIM) };

describe("remaskDocuments", () => {
  it("re-chunks a stale crawled page from the new mask", async () => {
    const { collectionId, embeddingModelId } = await bootstrap("remask-page");
    const docId = await seedStaleDoc({
      collectionId,
      embeddingModelId,
      kind: "web_page",
      dataSourceKind: "web",
      externalId: "https://example.com/handling",
      withChunk: true,
    });

    await expect(countStaleMaskRows()).resolves.toBe(1);
    const result = await remaskDocuments(deps);
    expect(result).toMatchObject({ checked: 1, reindexedPages: 1, requeuedPush: 0, maskedOnly: 0 });

    const [doc] = await db
      .select({
        rawText: sourceDocument.rawText,
        maskedText: sourceDocument.maskedText,
        piiMaskConfig: sourceDocument.piiMaskConfig,
      })
      .from(sourceDocument)
      .where(eq(sourceDocument.id, docId));
    expect(doc?.rawText).toBe(PII_TEXT);
    expect(doc?.maskedText).toContain(PII_MASK_TOKENS.personnummer);
    expect(doc?.piiMaskConfig).toBe(maskConfigKey());

    // Chunks were rebuilt from the masked variant.
    const chunks = await db
      .select({ text: chunk.text })
      .from(chunk)
      .where(eq(chunk.sourceDocumentId, docId));
    expect(chunks.length).toBeGreaterThan(0);
    for (const c of chunks) {
      expect(c.text).not.toContain("19121212-1212");
    }

    await expect(countStaleMaskRows()).resolves.toBe(0);
    // A second pass finds nothing to do.
    await expect(remaskDocuments(deps)).resolves.toMatchObject({ checked: 0 });
  });

  it("treats rows that predate masking (NULL config) as stale", async () => {
    const { collectionId, embeddingModelId } = await bootstrap("remask-null");
    const docId = await seedStaleDoc({
      collectionId,
      embeddingModelId,
      kind: "web_page",
      dataSourceKind: "web",
      externalId: "https://example.com/legacy",
      withChunk: true,
      staleConfig: null,
    });

    await expect(countStaleMaskRows()).resolves.toBe(1);
    const result = await remaskDocuments(deps);
    expect(result).toMatchObject({ checked: 1, reindexedPages: 1 });

    const [doc] = await db
      .select({ piiMaskConfig: sourceDocument.piiMaskConfig })
      .from(sourceDocument)
      .where(eq(sourceDocument.id, docId));
    expect(doc?.piiMaskConfig).toBe(maskConfigKey());
  });

  it("flips a stale push document to pending for the drain job", async () => {
    const { slug, collectionId } = await bootstrap("remask-push");
    void collectionId;
    const source = await createPushDataSourceForCollection(slug, { name: "Push" });
    const outcome = await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      text: PII_TEXT,
    });
    // Rewind the row to the "masking off" era.
    await db
      .update(sourceDocument)
      .set({ maskedText: null, piiMaskConfig: "", status: "ready" })
      .where(eq(sourceDocument.id, outcome.id));

    const result = await remaskDocuments(deps);
    expect(result).toMatchObject({ requeuedPush: 1 });

    const [doc] = await db
      .select({
        status: sourceDocument.status,
        maskedText: sourceDocument.maskedText,
        piiMaskConfig: sourceDocument.piiMaskConfig,
      })
      .from(sourceDocument)
      .where(eq(sourceDocument.id, outcome.id));
    expect(doc?.status).toBe("pending");
    expect(doc?.maskedText).toContain(PII_MASK_TOKENS.personnummer);
    expect(doc?.piiMaskConfig).toBe(maskConfigKey());
  });

  it("updates only the document text for file kinds and stamps current rows without rework", async () => {
    const { collectionId, embeddingModelId } = await bootstrap("remask-file");
    const fileDocId = await seedStaleDoc({
      collectionId,
      embeddingModelId,
      kind: "file",
      dataSourceKind: "web",
      externalId: "https://example.com/bilaga.pdf",
      withChunk: true,
    });
    // A clean stale row: no PII, so only the config stamp changes.
    const [ds] = await db
      .insert(dataSource)
      .values({ collectionId, kind: "web", name: "clean", slug: "clean" })
      .returning({ id: dataSource.id });
    await db.insert(sourceDocument).values({
      collectionId,
      dataSourceId: ds!.id,
      kind: "web_page",
      externalId: "https://example.com/ren",
      rawText: "ingenting känsligt",
      piiMaskConfig: "",
      contentHash: Buffer.from("clean"),
      status: "ready",
      embeddingModelId,
      effectiveDate: new Date(),
    });

    const result = await remaskDocuments(deps);
    expect(result).toMatchObject({ checked: 2, maskedOnly: 1, reindexedPages: 0 });

    const [fileDoc] = await db
      .select({
        maskedText: sourceDocument.maskedText,
        piiMaskConfig: sourceDocument.piiMaskConfig,
      })
      .from(sourceDocument)
      .where(eq(sourceDocument.id, fileDocId));
    expect(fileDoc?.maskedText).toContain(PII_MASK_TOKENS.personnummer);
    expect(fileDoc?.piiMaskConfig).toBe(maskConfigKey());

    // The file's chunks were deliberately left for the next re-ingest.
    const chunks = await db
      .select({ text: chunk.text })
      .from(chunk)
      .where(eq(chunk.sourceDocumentId, fileDocId));
    expect(chunks[0]?.text).toContain("19121212-1212");

    await expect(countStaleMaskRows()).resolves.toBe(0);
  });
});
