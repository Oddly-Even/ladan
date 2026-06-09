import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";

import { db } from "@/lib/db/client";
import { chunk, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { deletePushDocument, upsertPushDocumentRaw } from "@/lib/data-sources/documents";
import { processPushIngest } from "@/lib/data-sources/process-push-ingest";
import { searchKnowledge } from "@/lib/mcp/search-service";
import { derivedTableName, tableExists } from "@/lib/db/chunk-embedding-tables";
import { closeReconcileQueueConnections } from "@/lib/queue/reconcile-queue";
import { closeFileIngestQueueConnections } from "@/lib/queue/file-ingest-queue";
import { closeQueueConnections } from "@/lib/queue/queues";
import { reconcileCollection } from "../helpers/reconcile";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 32;

afterAll(async () => {
  await closeReconcileQueueConnections();
  await closeFileIngestQueueConnections();
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, data_source, source_document, embedding_model, embedding_cache, provider_credential, chunk, usage_event RESTART IDENTITY CASCADE`,
  );
});

async function seedPushSource() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Push source test",
    apiKey: "sk-test-push-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "Push test embedding",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
    chunkSize: 24,
    chunkOverlap: 0,
  });
  const collection = await createCollection({
    slug: "push-docs",
    name: "Push docs",
    embeddingModelId: model.id,
  });
  const source = await createPushDataSourceForCollection(collection.slug, {
    name: "Enterprise content",
  });
  return { collection, model, source };
}

/** Wraps a deterministic embedder to count `doEmbed` calls + values seen. */
function countingEmbedder(): EmbeddingModelV3 & { calls: number; lastValues: string[] } {
  const inner = deterministicEmbedder(DIM, "push-provider");
  const wrapped = {
    ...inner,
    calls: 0,
    lastValues: [] as string[],
    async doEmbed(opts: Parameters<EmbeddingModelV3["doEmbed"]>[0]) {
      wrapped.calls++;
      wrapped.lastValues = [...opts.values];
      return inner.doEmbed(opts);
    },
  };
  return wrapped;
}

/** Drive the async drain path with a test embedder. */
function ingest(dataSourceId: string, embedder: EmbeddingModelV3, opts?: { batchSize?: number }) {
  return processPushIngest(dataSourceId, {
    embeddingModelFactory: async () => embedder,
    ...opts,
  });
}

describe("push data sources", () => {
  it("upserts by externalId, indexes async, reconciles into search, and deletes chunks", async () => {
    const { collection, model, source } = await seedPushSource();
    const embedder = deterministicEmbedder(DIM, "push-provider");

    const created = await upsertPushDocumentRaw(source.id, {
      externalId: "case-123",
      title: "Case 123",
      uri: "urn:case:123",
      text: "Alpha enterprise policy. Beta support routine.",
      metadata: { system: "crm" },
    });
    expect(created.kind).toBe("accepted");
    expect(created.status).toBe("pending");

    await ingest(source.id, embedder);

    const updated = await upsertPushDocumentRaw(source.id, {
      externalId: "case-123",
      title: "Case 123 updated",
      uri: "urn:case:123",
      text: "Gamma enterprise policy. Delta support routine.",
      metadata: { system: "crm", revision: 2 },
    });
    expect(updated.kind).toBe("accepted");
    expect(updated.id).toBe(created.id);
    await ingest(source.id, embedder);

    const docs = await db.select().from(sourceDocument);
    expect(docs).toHaveLength(1);
    expect(docs[0]?.title).toBe("Case 123 updated");
    expect(docs[0]?.status).toBe("ready");
    expect(docs[0]?.rawText).toContain("Gamma enterprise policy");

    const chunks = await db.select().from(chunk).where(eq(chunk.sourceDocumentId, updated.id));
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((c) => c.text.includes("Gamma") || c.text.includes("Delta"))).toBe(true);

    await reconcileCollection(collection.id);
    const tableName = derivedTableName({
      collectionId: collection.id,
      type: "document",
      modelKey: model.seq,
      dim: DIM,
    });
    expect(await tableExists(tableName)).toBe(true);

    const hits = await searchKnowledge(
      {
        collectionIds: [collection.id],
        query: "Gamma enterprise policy",
        topK: 3,
        types: ["document"],
      },
      {
        embedQuery: async () => {
          const out = await embedder.doEmbed({ values: ["Gamma enterprise policy"] });
          const first = out.embeddings[0];
          if (!first) throw new Error("no embedding");
          return first;
        },
      },
    );
    expect(hits[0]?.sourceType).toBe("document");
    expect(hits[0]?.title).toBe("Case 123 updated");
    expect(hits[0]?.source_url).toBe("urn:case:123");

    const deleted = await deletePushDocument(source.id, "case-123");
    expect(deleted.kind).toBe("deleted");
    expect(await deletePushDocument(source.id, "case-123")).toEqual({ kind: "not-found" });

    const remaining = await db
      .select()
      .from(chunk)
      .where(and(eq(chunk.sourceDocumentId, updated.id), eq(chunk.embeddingModelId, model.id)));
    expect(remaining).toHaveLength(0);
  });

  it("transitions pending → ready and only writes chunks at ingest time", async () => {
    const { source } = await seedPushSource();
    const embedder = deterministicEmbedder(DIM, "push-provider");

    const out = await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      title: "Doc 1",
      text: "Some indexable content here.",
    });
    expect(out.status).toBe("pending");

    let row = (await db.select().from(sourceDocument))[0];
    expect(row?.status).toBe("pending");
    expect(row?.indexedAt).toBeNull();
    expect(await db.select().from(chunk)).toHaveLength(0);

    const result = await ingest(source.id, embedder);
    expect(result).toMatchObject({ claimed: 1, ready: 1, failed: 0 });

    row = (await db.select().from(sourceDocument))[0];
    expect(row?.status).toBe("ready");
    expect(row?.indexedAt).not.toBeNull();
    expect((await db.select().from(chunk)).length).toBeGreaterThan(0);
  });

  it("short-circuits an unchanged re-push: no rewrite, no re-embed", async () => {
    const { source } = await seedPushSource();
    const embedder = countingEmbedder();

    const first = await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      title: "Doc 1",
      text: "Stable content that will not change.",
    });
    expect(first.kind).toBe("accepted");
    await ingest(source.id, embedder);
    const callsAfterFirst = embedder.calls;
    expect(callsAfterFirst).toBeGreaterThan(0);

    const before = (await db.select().from(sourceDocument))[0];

    // Identical re-push → unchanged, no status churn.
    const second = await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      title: "Doc 1",
      text: "Stable content that will not change.",
    });
    expect(second.kind).toBe("unchanged");
    expect(second.status).toBe("ready");

    const after = (await db.select().from(sourceDocument))[0];
    expect(after?.updatedAt.getTime()).toBe(before?.updatedAt.getTime());

    // Nothing pending → the drain claims zero and never re-embeds.
    const result = await ingest(source.id, embedder);
    expect(result.claimed).toBe(0);
    expect(embedder.calls).toBe(callsAfterFirst);
  });

  it("keeps pending docs out of search until ingested (async visibility)", async () => {
    const { collection, source } = await seedPushSource();
    const embedder = deterministicEmbedder(DIM, "push-provider");
    const embedQuery = async () => {
      const out = await embedder.doEmbed({ values: ["sovereign data platform"] });
      const first = out.embeddings[0];
      if (!first) throw new Error("no embedding");
      return first;
    };

    await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      title: "Sovereign",
      text: "Sovereign data platform overview.",
    });
    await reconcileCollection(collection.id);
    let hits = await searchKnowledge(
      {
        collectionIds: [collection.id],
        query: "sovereign data platform",
        topK: 3,
        types: ["document"],
      },
      { embedQuery },
    );
    expect(hits).toHaveLength(0);

    await ingest(source.id, embedder);
    await reconcileCollection(collection.id);
    hits = await searchKnowledge(
      {
        collectionIds: [collection.id],
        query: "sovereign data platform",
        topK: 3,
        types: ["document"],
      },
      { embedQuery },
    );
    expect(hits[0]?.title).toBe("Sovereign");
  });

  it("batches embedding across documents in one provider call", async () => {
    const { source } = await seedPushSource();
    const embedder = countingEmbedder();

    // Three short docs → one chunk each. With a batch size ≥ 3 the drain
    // embeds all three chunks in a SINGLE provider call (cross-document
    // batching), not one call per document.
    for (const n of [1, 2, 3]) {
      await upsertPushDocumentRaw(source.id, {
        externalId: `doc-${n}`,
        title: `Doc ${n}`,
        text: `Short text number ${n}.`,
      });
    }

    const result = await ingest(source.id, embedder, { batchSize: 64 });
    expect(result).toMatchObject({ claimed: 3, ready: 3, failed: 0 });
    expect(embedder.calls).toBe(1);
    expect(embedder.lastValues).toHaveLength(3);
  });
});
