/**
 * Ingest PII scan (`src/lib/pii/**`):
 *
 *   1. `upsertPushDocumentRaw` and `persistPage` set `pii_counts` +
 *      `pii_scanned_at` at write time; a re-upsert with cleaned text resets the
 *      flags to `{}`.
 *   2. `backfillPiiCounts` fills `NULL` rows (pre-scan writes) and is
 *      idempotent; `countStaleBackfillRows` backs the dashboard panel.
 *   3. `listDocumentsWithPiiCommand` returns flagged documents (kinds + counts,
 *      no raw text) and honours the collection filter.
 *   4. `enqueuePiiBackfillCommand` reports the stale count, queues the
 *      `pii-backfill` job, and lands an audit row.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, collection, dataSource, sourceDocument } from "@/lib/db/schema";
import { makeAuthzContext, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { listPushDocuments, upsertPushDocumentRaw } from "@/lib/data-sources/documents";
import { persistPage } from "@/lib/indexer/persistence";
import { backfillPiiCounts, countStaleBackfillRows } from "@/lib/pii/backfill";
import { maskConfigKey, PII_MASK_TOKENS } from "@/lib/pii/scan";
import { invalidatePiiSafeSetCache } from "@/lib/pii/safe-list";
import { enqueuePiiBackfillCommand } from "@/lib/commands/health";
import { listDocumentsWithPiiCommand } from "@/lib/commands/sources";
import { closeFileIngestQueueConnections, fileIngestQueue } from "@/lib/queue/file-ingest-queue";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 1536;
const PII_TEXT = "Sökanden 19121212-1212 nås på tolvan@example.se.";

afterAll(async () => {
  await closeQueueConnections();
  await closeFileIngestQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, pii_safe_value, audit_log RESTART IDENTITY CASCADE`,
  );
  // Counts and masking consult the safe list — start from an empty one even
  // when another file (pii-safe-list) ran before us in this worker, and don't
  // trust its still-warm TTL cache.
  invalidatePiiSafeSetCache();
});

function adminCtx(): AuthzContext {
  return makeAuthzContext({
    actorKind: "operator",
    actorRef: "user-admin",
    ability: abilityForRole("admin"),
  });
}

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

async function piiColumnsOf(docId: string) {
  const [row] = await db
    .select({ piiCounts: sourceDocument.piiCounts, piiScannedAt: sourceDocument.piiScannedAt })
    .from(sourceDocument)
    .where(eq(sourceDocument.id, docId));
  return row;
}

describe("PII scan at ingest", () => {
  it("flags a pushed document, stores the masked variant alongside the original, and resets the flags when the text is cleaned", async () => {
    const { slug } = await bootstrap("pii-push");
    const source = await createPushDataSourceForCollection(slug, { name: "Push" });

    const outcome = await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      title: "Ärende",
      text: PII_TEXT,
    });
    const flagged = await piiColumnsOf(outcome.id);
    expect(flagged?.piiCounts).toEqual({ personnummer: 1, email: 1 });
    expect(flagged?.piiScannedAt).toBeInstanceOf(Date);

    // raw_text keeps the unmodified original (so masking is rebuildable);
    // masked_text carries the variant the drain job chunks from. The default
    // PII_MASK_KINDS masks identity numbers and leaves emails indexed.
    const [stored] = await db
      .select({
        rawText: sourceDocument.rawText,
        maskedText: sourceDocument.maskedText,
        piiMaskConfig: sourceDocument.piiMaskConfig,
      })
      .from(sourceDocument)
      .where(eq(sourceDocument.id, outcome.id));
    expect(stored?.rawText).toBe(PII_TEXT);
    expect(stored?.maskedText).not.toContain("19121212-1212");
    expect(stored?.maskedText).toContain(PII_MASK_TOKENS.personnummer);
    expect(stored?.maskedText).toContain("tolvan@example.se");
    expect(stored?.piiMaskConfig).toBe(maskConfigKey());

    const cleaned = await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      title: "Ärende",
      text: "Sökanden [maskerad] har beviljats.",
    });
    const clean = await piiColumnsOf(cleaned.id);
    expect(clean?.piiCounts).toEqual({});
  });

  it("flags a crawled page at persist time", async () => {
    const { slug, collectionId, embeddingModelId } = await bootstrap("pii-crawl");
    void slug;
    const [ds] = await db
      .insert(dataSource)
      .values({ collectionId, kind: "web", name: "web", slug: "web" })
      .returning({ id: dataSource.id });
    if (!ds) throw new Error("test setup: data_source insert failed");

    const result = await persistPage({
      collectionId,
      dataSourceId: ds.id,
      page: {
        url: "https://example.com/handling",
        title: "Handling",
        rawText: PII_TEXT,
        contentHash: Buffer.from("v1"),
        etag: null,
        lastModified: null,
        publishedAt: null,
        modifiedAt: null,
        dateSources: null,
      },
      chunks: [PII_TEXT],
      embeddingModelId,
    });
    const flagged = await piiColumnsOf(result.sourceDocumentId);
    expect(flagged?.piiCounts).toEqual({ personnummer: 1, email: 1 });
  });

  it("backfills NULL rows and is idempotent", async () => {
    const { slug, collectionId, embeddingModelId } = await bootstrap("pii-backfill");
    void slug;
    const [ds] = await db
      .insert(dataSource)
      .values({ collectionId, kind: "push", name: "legacy", slug: "legacy" })
      .returning({ id: dataSource.id });
    if (!ds) throw new Error("test setup: data_source insert failed");
    // Direct inserts emulate rows written before the scan existed.
    const seed = (externalId: string, rawText: string) => ({
      collectionId,
      dataSourceId: ds.id,
      kind: "push" as const,
      externalId,
      rawText,
      contentHash: Buffer.from(externalId),
      embeddingModelId,
      effectiveDate: new Date(),
    });
    await db
      .insert(sourceDocument)
      .values([seed("legacy-pii", PII_TEXT), seed("legacy-clean", "ingenting känsligt här")]);

    await expect(countStaleBackfillRows()).resolves.toBe(2);
    const first = await backfillPiiCounts({ batchSize: 1 });
    expect(first).toEqual({ scanned: 2, flagged: 1 });
    await expect(countStaleBackfillRows()).resolves.toBe(0);

    const second = await backfillPiiCounts();
    expect(second).toEqual({ scanned: 0, flagged: 0 });

    const [flaggedRow] = await db
      .select({ piiCounts: sourceDocument.piiCounts })
      .from(sourceDocument)
      .where(eq(sourceDocument.externalId, "legacy-pii"));
    expect(flaggedRow?.piiCounts).toEqual({ personnummer: 1, email: 1 });
    const [cleanRow] = await db
      .select({ piiCounts: sourceDocument.piiCounts })
      .from(sourceDocument)
      .where(eq(sourceDocument.externalId, "legacy-clean"));
    expect(cleanRow?.piiCounts).toEqual({});
  });

  it("enqueuePiiBackfillCommand queues the job, reports the stale count, and audits", async () => {
    const { collectionId, embeddingModelId } = await bootstrap("pii-backfill-cmd");
    const [ds] = await db
      .insert(dataSource)
      .values({ collectionId, kind: "push", name: "legacy", slug: "legacy" })
      .returning({ id: dataSource.id });
    if (!ds) throw new Error("test setup: data_source insert failed");
    await db.insert(sourceDocument).values({
      collectionId,
      dataSourceId: ds.id,
      kind: "push",
      externalId: "legacy-unscanned",
      rawText: PII_TEXT,
      contentHash: Buffer.from("legacy-unscanned"),
      embeddingModelId,
      effectiveDate: new Date(),
    });

    const res = await enqueuePiiBackfillCommand(adminCtx());
    expect(res).toEqual({ enqueued: true, staleCount: 1 });

    const job = await fileIngestQueue().getJob("pii-backfill");
    expect(job?.name).toBe("pii-backfill");
    await job?.remove();

    const rows = await db.select().from(auditLog).where(eq(auditLog.action, "admin.pii.backfill"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.result).toBe("ok");
  });

  it("lists flagged documents with counts only, honouring the collection filter", async () => {
    const a = await bootstrap("pii-list-a");
    const b = await bootstrap("pii-list-b");
    const sourceA = await createPushDataSourceForCollection(a.slug, { name: "Push A" });
    const sourceB = await createPushDataSourceForCollection(b.slug, { name: "Push B" });
    await upsertPushDocumentRaw(sourceA.id, { externalId: "a-1", text: PII_TEXT });
    await upsertPushDocumentRaw(sourceA.id, { externalId: "a-2", text: "ren text" });
    await upsertPushDocumentRaw(sourceB.id, { externalId: "b-1", text: PII_TEXT });

    const all = await listDocumentsWithPiiCommand(adminCtx());
    expect(all.total).toBe(2);
    expect(all.items.map((i) => i.externalId).sort()).toEqual(["a-1", "b-1"]);
    expect(all.items[0]).not.toHaveProperty("rawText");

    const onlyA = await listDocumentsWithPiiCommand(adminCtx(), { collectionId: a.collectionId });
    expect(onlyA.total).toBe(1);
    expect(onlyA.items[0]?.externalId).toBe("a-1");
    expect(onlyA.items[0]?.piiCounts).toEqual({ personnummer: 1, email: 1 });
  });

  it("filters the inventory and the push listing by kind", async () => {
    const { slug } = await bootstrap("pii-kind");
    const source = await createPushDataSourceForCollection(slug, { name: "Push" });
    await upsertPushDocumentRaw(source.id, { externalId: "pnr-doc", text: PII_TEXT });
    await upsertPushDocumentRaw(source.id, {
      externalId: "email-doc",
      text: "Kontakta oss på info@example.se.",
    });

    const pnrOnly = await listDocumentsWithPiiCommand(adminCtx(), { kind: "personnummer" });
    expect(pnrOnly.items.map((i) => i.externalId)).toEqual(["pnr-doc"]);
    const emailOnly = await listDocumentsWithPiiCommand(adminCtx(), { kind: "email" });
    expect(emailOnly.items.map((i) => i.externalId).sort()).toEqual(["email-doc", "pnr-doc"]);

    const pushPnr = await listPushDocuments(source.id, { pii: "personnummer" });
    expect(pushPnr.items.map((i) => i.externalId)).toEqual(["pnr-doc"]);
    const pushAny = await listPushDocuments(source.id, { pii: "any" });
    expect(pushAny.total).toBe(2);
  });
});
