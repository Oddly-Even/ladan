import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";

import { db } from "@/lib/db/client";
import { chunk, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import {
  deletePushDocument,
  sweepUnseenPushDocuments,
  upsertPushDocumentRaw,
} from "@/lib/data-sources/documents";
import { processPushIngest } from "@/lib/data-sources/process-push-ingest";
import { searchKnowledge } from "@/lib/mcp/search-service";
import { derivedTableName, tableExists, type PageType } from "@/lib/db/chunk-embedding-tables";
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

  it("moves/renames a doc without re-embedding (presentational hash split)", async () => {
    const { collection, source } = await seedPushSource();
    const embedder = countingEmbedder();

    const first = await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      title: "Quarterly report",
      path: ["Shared Documents", "Finance"],
      text: "Unchanging body text for the quarterly report.",
    });
    expect(first.needsDrain).toBe(true);
    await ingest(source.id, embedder);
    const callsAfterFirst = embedder.calls;
    expect(callsAfterFirst).toBeGreaterThan(0);

    const indexedAtBefore = (await db.select().from(sourceDocument))[0]?.indexedAt;

    // Same text, new folder + title → row rewritten in place, NOT re-embedded.
    const moved = await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      title: "Quarterly report (FY24)",
      path: ["Shared Documents", "Finance", "Archive"],
      text: "Unchanging body text for the quarterly report.",
    });
    expect(moved.kind).toBe("accepted");
    expect(moved.needsDrain).toBe(false);
    expect(moved.status).toBe("ready");

    const afterMove = (await db.select().from(sourceDocument))[0];
    expect(afterMove?.status).toBe("ready");
    expect(afterMove?.path).toEqual(["Shared Documents", "Finance", "Archive"]);
    expect(afterMove?.title).toBe("Quarterly report (FY24)");
    expect(afterMove?.pathText).toBe("\x1fShared Documents\x1fFinance\x1fArchive\x1f");
    // indexedAt preserved — no re-index happened.
    expect(afterMove?.indexedAt?.getTime()).toBe(indexedAtBefore?.getTime());

    // Drain claims nothing; the provider is never called again.
    const result = await ingest(source.id, embedder);
    expect(result.claimed).toBe(0);
    expect(embedder.calls).toBe(callsAfterFirst);

    // The move is immediately visible to search via the live row join.
    await reconcileCollection(collection.id);
    const hits = await searchKnowledge(
      {
        collectionIds: [collection.id],
        query: "quarterly report body text",
        topK: 3,
        types: ["document"],
      },
      {
        embedQuery: async () => {
          const out = await embedder.doEmbed({ values: ["quarterly report body text"] });
          const firstVec = out.embeddings[0];
          if (!firstVec) throw new Error("no embedding");
          return firstVec;
        },
      },
    );
    expect(hits[0]?.title).toBe("Quarterly report (FY24)");

    // A real content change DOES flip back to pending and re-embeds.
    const edited = await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      title: "Quarterly report (FY24)",
      path: ["Shared Documents", "Finance", "Archive"],
      text: "Rewritten body text with materially different content.",
    });
    expect(edited.needsDrain).toBe(true);
    expect(edited.status).toBe("pending");
    const reindexed = await ingest(source.id, embedder);
    expect(reindexed.claimed).toBe(1);
    expect(embedder.calls).toBeGreaterThan(callsAfterFirst);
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

  it("scopes search to a folder subtree via pathPrefix and surfaces folderPath", async () => {
    const { collection, source } = await seedPushSource();
    const embedder = deterministicEmbedder(DIM, "push-provider");
    const embedQuery = async () => {
      const out = await embedder.doEmbed({ values: ["enterprise policy document"] });
      const first = out.embeddings[0];
      if (!first) throw new Error("no embedding");
      return first;
    };

    await upsertPushDocumentRaw(source.id, {
      externalId: "hr-1",
      title: "HR onboarding",
      path: ["Shared Documents", "HR"],
      text: "Enterprise policy document about onboarding.",
    });
    await upsertPushDocumentRaw(source.id, {
      externalId: "hr-2",
      title: "HR benefits",
      path: ["Shared Documents", "HR", "Benefits"],
      text: "Enterprise policy document about benefits.",
    });
    await upsertPushDocumentRaw(source.id, {
      externalId: "fin-1",
      title: "Finance budget",
      path: ["Shared Documents", "Finance"],
      text: "Enterprise policy document about the budget.",
    });
    await ingest(source.id, embedder);
    await reconcileCollection(collection.id);

    const base = {
      collectionIds: [collection.id],
      query: "enterprise policy document",
      topK: 10,
      types: ["document"] satisfies PageType[],
    };

    // Subtree scope: HR and below, never Finance.
    const hrHits = await searchKnowledge(
      { ...base, pathPrefix: ["Shared Documents", "HR"] },
      { embedQuery },
    );
    expect(hrHits.map((h) => h.title).sort()).toEqual(["HR benefits", "HR onboarding"]);
    expect(hrHits.every((h) => h.folderPath?.[1] === "HR")).toBe(true);

    // Deeper scope narrows further.
    const benefitsHits = await searchKnowledge(
      { ...base, pathPrefix: ["Shared Documents", "HR", "Benefits"] },
      { embedQuery },
    );
    expect(benefitsHits.map((h) => h.title)).toEqual(["HR benefits"]);

    // No scope → every folder, with folderPath populated.
    const allHits = await searchKnowledge(base, { embedQuery });
    expect(allHits).toHaveLength(3);
    expect(allHits.find((h) => h.title === "Finance budget")?.folderPath).toEqual([
      "Shared Documents",
      "Finance",
    ]);
  });

  it("sync sweep deletes only documents not re-seen since the watermark", async () => {
    const { collection, source } = await seedPushSource();
    const embedder = deterministicEmbedder(DIM, "push-provider");

    for (const n of [1, 2, 3]) {
      await upsertPushDocumentRaw(source.id, {
        externalId: `doc-${n}`,
        title: `Doc ${n}`,
        text: `Body for document ${n}.`,
      });
    }
    await ingest(source.id, embedder);

    // Simulate "all synced a while ago" so the watermark math is deterministic
    // without sleeps.
    await db.execute(sql`UPDATE source_document SET last_seen_at = '2020-01-01T00:00:00Z'`);
    const since = new Date("2023-01-01T00:00:00Z");

    // Re-push doc-1 and doc-2 UNCHANGED — the no-op branch must still bump
    // last_seen_at past the watermark, or the sweep would wrongly delete them.
    const repush1 = await upsertPushDocumentRaw(source.id, {
      externalId: "doc-1",
      title: "Doc 1",
      text: "Body for document 1.",
    });
    const repush2 = await upsertPushDocumentRaw(source.id, {
      externalId: "doc-2",
      title: "Doc 2",
      text: "Body for document 2.",
    });
    expect(repush1.kind).toBe("unchanged");
    expect(repush2.kind).toBe("unchanged");

    // dryRun reports the single orphan (doc-3) without deleting.
    const preview = await sweepUnseenPushDocuments(source.id, since, { dryRun: true });
    expect(preview).toMatchObject({ deleted: 1, dryRun: true });
    expect(await db.select().from(sourceDocument)).toHaveLength(3);

    const swept = await sweepUnseenPushDocuments(source.id, since);
    expect(swept).toMatchObject({ deleted: 1, dryRun: false });
    expect(swept.collectionId).toBe(collection.id);

    const remaining = await db.select().from(sourceDocument);
    expect(remaining.map((r) => r.externalId).sort()).toEqual(["doc-1", "doc-2"]);
    // The two survivors keep their chunks; the orphan's went with it (cascade).
    expect(await db.select().from(chunk)).not.toHaveLength(0);
  });
});
