import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { POST as FILE_PUSH } from "@/app/api/sources/[id]/documents/file/route";
import { db } from "@/lib/db/client";
import { apiKeyDataSource, uploadedFile } from "@/lib/db/schema";
import { createApiKey } from "@/lib/auth/api-keys";
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";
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
