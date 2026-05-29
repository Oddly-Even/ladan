import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chunk, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { deletePushDocument, upsertPushDocument } from "@/lib/data-sources/documents";
import { searchKnowledge } from "@/lib/mcp/search-service";
import { derivedTableName, tableExists } from "@/lib/db/chunk-embedding-tables";
import { closeReconcileQueueConnections } from "@/lib/queue/reconcile-queue";
import { closeQueueConnections } from "@/lib/queue/queues";
import { reconcileCollection } from "../helpers/reconcile";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 32;

afterAll(async () => {
  await closeReconcileQueueConnections();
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

describe("push data sources", () => {
  it("upserts pushed documents by externalId, reconciles them into search, and deletes chunks", async () => {
    const { collection, model, source } = await seedPushSource();
    const embedder = deterministicEmbedder(DIM, "push-provider");

    const created = await upsertPushDocument(
      source.id,
      {
        externalId: "case-123",
        title: "Case 123",
        uri: "urn:case:123",
        text: "Alpha enterprise policy. Beta support routine.",
        metadata: { system: "crm" },
      },
      { embeddingModelFactory: async () => embedder },
    );

    const updated = await upsertPushDocument(
      source.id,
      {
        externalId: "case-123",
        title: "Case 123 updated",
        uri: "urn:case:123",
        text: "Gamma enterprise policy. Delta support routine.",
        metadata: { system: "crm", revision: 2 },
      },
      { embeddingModelFactory: async () => embedder },
    );

    expect(updated.id).toBe(created.id);
    expect(updated.title).toBe("Case 123 updated");

    const docs = await db.select().from(sourceDocument);
    expect(docs).toHaveLength(1);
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
});
