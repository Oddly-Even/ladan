import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { POST as FILE_PUSH } from "@/app/api/sources/[id]/documents/file/route";
import { DELETE as DOC_DELETE } from "@/app/api/sources/[id]/documents/[externalId]/route";
import { db } from "@/lib/db/client";
import { apiKeyDataSource, chunk, sourceDocument, uploadedFile } from "@/lib/db/schema";
import { createApiKey } from "@/lib/auth/api-keys";
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { pushSourceProgress } from "@/lib/data-sources/documents";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { searchKnowledge } from "@/lib/mcp/search-service";
import { createCollection } from "@/lib/providers/collections";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { closeReconcileQueueConnections } from "@/lib/queue/reconcile-queue";
import { closeFileIngestQueueConnections } from "@/lib/queue/file-ingest-queue";
import { reconcileCollection } from "../helpers/reconcile";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 32;

afterAll(async () => {
  await closeReconcileQueueConnections();
  await closeFileIngestQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE api_key, api_key_data_source, collection, data_source, source_document, uploaded_file, embedding_model, embedding_cache, provider_credential, chunk, usage_event RESTART IDENTITY CASCADE`,
  );
});

async function seed() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Binary push test",
    apiKey: "sk-test-binary-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "Binary embedding",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
    chunkSize: 24,
    chunkOverlap: 0,
  });
  const collection = await createCollection({
    slug: "binary-docs",
    name: "Binary docs",
    embeddingModelId: model.id,
  });
  const source = await createPushDataSourceForCollection(collection.slug, {
    name: "Binary source",
  });
  const key = await createApiKey({ name: "binary key", scopeKind: "all" });
  await db.insert(apiKeyDataSource).values({ apiKeyId: key.id, dataSourceId: source.id });
  return { collection, source, key };
}

describe("binary push REST API", () => {
  it("uploads a file tagged with the data source and indexes it through file-ingest", async () => {
    const { collection, source, key } = await seed();

    const form = new FormData();
    form.set(
      "file",
      new File(["Sovereign infrastructure handbook content."], "handbook.txt", {
        type: "text/plain",
      }),
    );

    const res = await FILE_PUSH(
      new Request(`http://localhost:3001/api/sources/${source.id}/documents/file`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.cleartext}` },
        body: form,
      }),
      { params: Promise.resolve({ id: source.id }) },
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as { id: string };

    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, body.id));
    expect(row?.dataSourceId).toBe(source.id);
    expect(row?.collectionId).toBe(collection.id);
    expect(row?.status).toBe("queued");

    // Drive the ingest worker path with a deterministic embedder.
    await processFileIngest(body.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });
    const [ready] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, body.id));
    expect(ready?.status).toBe("ready");

    await reconcileCollection(collection.id);
    const hits = await searchKnowledge(
      {
        collectionIds: [collection.id],
        query: "Sovereign infrastructure handbook",
        topK: 3,
        types: ["file"],
      },
      {
        embedQuery: async () => {
          const e = deterministicEmbedder(DIM, "provider");
          const out = await e.doEmbed({ values: ["Sovereign infrastructure handbook"] });
          const first = out.embeddings[0];
          if (!first) throw new Error("no embedding");
          return first;
        },
      },
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.sourceType).toBe("file");
  });

  it("upserts by externalId and deletes through DELETE /documents/{externalId}", async () => {
    const { source, key } = await seed();

    async function pushFile(contents: string) {
      const form = new FormData();
      form.set("file", new File([contents], "report.txt", { type: "text/plain" }));
      form.set("externalId", "report-1");
      const res = await FILE_PUSH(
        new Request(`http://localhost:3001/api/sources/${source.id}/documents/file`, {
          method: "POST",
          headers: { authorization: `Bearer ${key.cleartext}` },
          body: form,
        }),
        { params: Promise.resolve({ id: source.id }) },
      );
      expect(res.status).toBe(202);
      return (await res.json()) as { id: string; kind: string; externalId: string | null };
    }

    async function deleteByExternalId() {
      return DOC_DELETE(
        new Request(`http://localhost:3001/api/sources/${source.id}/documents/report-1`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${key.cleartext}` },
        }),
        { params: Promise.resolve({ id: source.id, externalId: "report-1" }) },
      );
    }

    // First push: accepted, identity persisted, visible in the status counts.
    const first = await pushFile("Quarterly report: original revision.");
    expect(first.kind).toBe("accepted");
    expect(first.externalId).toBe("report-1");
    const progress = await pushSourceProgress(source.id);
    expect(progress.counts.pending).toBe(1);

    await processFileIngest(first.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });
    const [firstRow] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, first.id));
    expect(firstRow?.status).toBe("ready");
    expect(firstRow?.externalId).toBe("report-1");
    // The ingest worker indexes collection files through a manual_upload
    // source_document keyed by the file's UUID; the chunks hang off it.
    const [doc] = await db
      .select({ id: sourceDocument.id })
      .from(sourceDocument)
      .where(eq(sourceDocument.externalId, first.id));
    expect(doc).toBeDefined();

    // Identical bytes: a true no-op — same row, still ready, nothing re-queued.
    const unchanged = await pushFile("Quarterly report: original revision.");
    expect(unchanged.kind).toBe("unchanged");
    expect(unchanged.id).toBe(first.id);
    const rowsAfterNoop = await db
      .select({ id: uploadedFile.id, status: uploadedFile.status })
      .from(uploadedFile)
      .where(eq(uploadedFile.dataSourceId, source.id));
    expect(rowsAfterNoop).toHaveLength(1);
    expect(rowsAfterNoop[0]?.status).toBe("ready");

    // Changed bytes: replaces the old file AND its manual_upload document.
    const second = await pushFile("Quarterly report: revised revision.");
    expect(second.kind).toBe("accepted");
    expect(second.id).not.toBe(first.id);
    const oldRows = await db.select().from(uploadedFile).where(eq(uploadedFile.id, first.id));
    expect(oldRows).toHaveLength(0);
    const oldDocs = await db
      .select({ id: sourceDocument.id })
      .from(sourceDocument)
      .where(eq(sourceDocument.externalId, first.id));
    expect(oldDocs).toHaveLength(0);

    await processFileIngest(second.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });
    const [secondDoc] = await db
      .select({ id: sourceDocument.id })
      .from(sourceDocument)
      .where(eq(sourceDocument.externalId, second.id));
    expect(secondDoc).toBeDefined();
    if (!secondDoc) throw new Error("expected manual_upload doc for second file");
    const chunksBefore = await db
      .select({ id: chunk.id })
      .from(chunk)
      .where(eq(chunk.sourceDocumentId, secondDoc.id));
    expect(chunksBefore.length).toBeGreaterThan(0);

    // Delete by externalId: file row, manual_upload document, and chunks all go.
    const del = await deleteByExternalId();
    expect(del.status).toBe(204);
    expect(await db.select().from(uploadedFile).where(eq(uploadedFile.id, second.id))).toHaveLength(
      0,
    );
    expect(
      await db
        .select({ id: sourceDocument.id })
        .from(sourceDocument)
        .where(eq(sourceDocument.externalId, second.id)),
    ).toHaveLength(0);
    expect(
      await db.select({ id: chunk.id }).from(chunk).where(eq(chunk.sourceDocumentId, secondDoc.id)),
    ).toHaveLength(0);

    // Nothing left under this identity: second delete is a 404.
    const again = await deleteByExternalId();
    expect(again.status).toBe(404);
  });

  it("rejects an out-of-scope bearer", async () => {
    const { source } = await seed();
    const stranger = await createApiKey({ name: "stranger", scopeKind: "all", apiAccess: false });
    const form = new FormData();
    form.set("file", new File(["x"], "x.txt", { type: "text/plain" }));
    const res = await FILE_PUSH(
      new Request(`http://localhost:3001/api/sources/${source.id}/documents/file`, {
        method: "POST",
        headers: { authorization: `Bearer ${stranger.cleartext}` },
        body: form,
      }),
      { params: Promise.resolve({ id: source.id }) },
    );
    expect(res.status).toBe(401);
  });
});
