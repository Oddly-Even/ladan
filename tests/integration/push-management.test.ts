import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { POST as BULK } from "@/app/api/sources/[id]/documents/bulk/route";
import { db } from "@/lib/db/client";
import { apiKeyDataSource, chunk, dataSource, sourceDocument } from "@/lib/db/schema";
import { createApiKey } from "@/lib/auth/api-keys";
import {
  listPushDocuments,
  retryFailedPushDocuments,
  upsertPushDocumentRaw,
} from "@/lib/data-sources/documents";
import {
  createPushDataSourceForCollection,
  deletePushDataSource,
  setDataSourcePaused,
} from "@/lib/data-sources/data-sources";
import { processPushIngest } from "@/lib/data-sources/process-push-ingest";
import { createCollection } from "@/lib/providers/collections";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { closeReconcileQueueConnections } from "@/lib/queue/reconcile-queue";
import { closeFileIngestQueueConnections } from "@/lib/queue/file-ingest-queue";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 32;

afterAll(async () => {
  await closeReconcileQueueConnections();
  await closeFileIngestQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE api_key, api_key_data_source, collection, data_source, source_document, embedding_model, embedding_cache, provider_credential, chunk, usage_event RESTART IDENTITY CASCADE`,
  );
});

async function seed() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Push mgmt test",
    apiKey: "sk-test-mgmt-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "Mgmt embedding",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
    chunkSize: 24,
    chunkOverlap: 0,
  });
  const collection = await createCollection({
    slug: "mgmt-docs",
    name: "Mgmt docs",
    embeddingModelId: model.id,
  });
  const source = await createPushDataSourceForCollection(collection.slug, { name: "Mgmt source" });
  return { collection, source };
}

const embedder = () => ({
  embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
});

describe("push source management", () => {
  it("lists documents with status filter, search, and pagination", async () => {
    const { source } = await seed();
    for (const n of [1, 2, 3]) {
      await upsertPushDocumentRaw(source.id, {
        externalId: `doc-${n}`,
        title: `Title ${n}`,
        text: `Body ${n}.`,
      });
    }
    // Force doc-2 to failed to exercise the status filter.
    await db
      .update(sourceDocument)
      .set({ status: "failed", error: "boom" })
      .where(eq(sourceDocument.externalId, "doc-2"));

    const all = await listPushDocuments(source.id, {});
    expect(all.total).toBe(3);
    expect(all.items).toHaveLength(3);

    const failed = await listPushDocuments(source.id, { status: "failed" });
    expect(failed.total).toBe(1);
    expect(failed.items[0]?.externalId).toBe("doc-2");

    const searched = await listPushDocuments(source.id, { search: "doc-3" });
    expect(searched.total).toBe(1);
    expect(searched.items[0]?.externalId).toBe("doc-3");

    const page = await listPushDocuments(source.id, { limit: 2, offset: 0 });
    expect(page.total).toBe(3);
    expect(page.items).toHaveLength(2);
  });

  it("requeues failed documents back to pending", async () => {
    const { source } = await seed();
    await upsertPushDocumentRaw(source.id, { externalId: "doc-1", text: "x" });
    await upsertPushDocumentRaw(source.id, { externalId: "doc-2", text: "y" });
    await db.update(sourceDocument).set({ status: "failed", error: "boom" });

    const result = await retryFailedPushDocuments(source.id);
    expect(result.requeued).toBe(2);
    const rows = await db.select().from(sourceDocument);
    expect(rows.every((r) => r.status === "pending" && r.error === null)).toBe(true);
  });

  it("deletes a push source and cascades its documents + chunks", async () => {
    const { collection, source } = await seed();
    await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      title: "D1",
      text: "hello world",
    });
    await processPushIngest(source.id, embedder());
    expect((await db.select().from(chunk)).length).toBeGreaterThan(0);

    const result = await deletePushDataSource(source.id);
    expect(result).toEqual({ collectionId: collection.id });
    expect(await db.select().from(dataSource).where(eq(dataSource.id, source.id))).toHaveLength(0);
    expect(await db.select().from(sourceDocument)).toHaveLength(0);
    expect(await db.select().from(chunk)).toHaveLength(0);

    // Deleting a missing/non-push source returns null.
    expect(await deletePushDataSource(source.id)).toBeNull();
  });

  it("pauses ingestion: drain skips, REST returns 409, resume drains", async () => {
    const { source } = await seed();
    const key = await createApiKey({ name: "mgmt key", scopeKind: "all" });
    await db.insert(apiKeyDataSource).values({ apiKeyId: key.id, dataSourceId: source.id });

    await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      title: "D1",
      text: "hello world",
    });
    await setDataSourcePaused(source.id, true);

    // Drain leaves the queued doc untouched while paused.
    const paused = await processPushIngest(source.id, embedder());
    expect(paused.claimed).toBe(0);
    expect(
      (await db.select().from(sourceDocument).where(eq(sourceDocument.status, "pending"))).length,
    ).toBe(1);

    // REST push is rejected with 409 while paused.
    const res = await BULK(
      new Request(`http://localhost:3001/api/sources/${source.id}/documents/bulk`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.cleartext}`, "content-type": "application/json" },
        body: JSON.stringify({ documents: [{ externalId: "doc-2", text: "z" }] }),
      }),
      { params: Promise.resolve({ id: source.id }) },
    );
    expect(res.status).toBe(409);

    // Resume → the queued doc drains to ready.
    await setDataSourcePaused(source.id, false);
    const resumed = await processPushIngest(source.id, embedder());
    expect(resumed.ready).toBe(1);
    const [row] = await db
      .select()
      .from(sourceDocument)
      .where(
        and(eq(sourceDocument.dataSourceId, source.id), eq(sourceDocument.externalId, "doc-1")),
      );
    expect(row?.status).toBe("ready");
  });
});
