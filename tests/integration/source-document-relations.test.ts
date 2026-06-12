import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chunk, sourceDocument, sourceDocumentRelation } from "@/lib/db/schema";
import { persistFilePage, persistPage } from "@/lib/indexer/persistence";
import { createCollection } from "@/lib/providers/collections";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { ensureWebDataSourceForCollection } from "@/lib/data-sources/data-sources";

const DIM = 1536;

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, provider_credential, crawl_source, chunk, source_document, data_source RESTART IDENTITY CASCADE`,
  );
});

async function setup() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Relations",
    apiKey: "sk-test-relations-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "Relations embeddings",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const collection = await createCollection({
    slug: "relations",
    name: "Relations",
    embeddingModelId: model.id,
  });
  const { source } = await createCrawlSourceForCollection(collection.slug, {
    url: "https://example.test",
    crawlType: "crawl",
    depth: 0,
  });
  const dataSource = await ensureWebDataSourceForCollection({
    collectionId: collection.id,
    crawlSourceId: source.id,
    name: source.url,
  });
  return { collection, dataSource, model };
}

describe("source document relations", () => {
  it("links crawled files back to their owning page document", async () => {
    const { collection, dataSource, model } = await setup();
    const parentUrl = "https://example.test/page";
    const fileUrl = "https://example.test/files/guide.pdf";

    await persistPage({
      collectionId: collection.id,
      dataSourceId: dataSource.id,
      page: {
        url: parentUrl,
        title: "Parent page",
        rawText: "Parent page body",
        contentHash: createHash("sha256").update("Parent page body").digest(),
        etag: null,
        lastModified: null,
        publishedAt: null,
        modifiedAt: null,
        dateSources: null,
      },
      chunks: ["# Parent page\n\nParent page body"],
      embeddingModelId: model.id,
    });

    await persistFilePage({
      collectionId: collection.id,
      dataSourceId: dataSource.id,
      page: {
        url: fileUrl,
        title: "Guide",
        rawText: "Guide file body",
        contentHash: createHash("sha256").update("Guide file body").digest(),
        mimeType: "application/pdf",
        linkedFromUrl: parentUrl,
        linkedFromTitle: "Parent page",
        etag: null,
        lastModified: null,
      },
      chunks: [{ text: "# Guide\n\nGuide file body", pageRange: "1" }],
      embeddingModelId: model.id,
    });

    const docs = await db.select().from(sourceDocument);
    expect(docs.map((doc) => doc.kind).sort()).toEqual(["file", "web_page"]);

    const [relation] = await db
      .select()
      .from(sourceDocumentRelation)
      .where(eq(sourceDocumentRelation.relationType, "attachment"));
    expect(relation).toBeDefined();

    const childChunks = await db
      .select({ id: chunk.id, sourceDocumentId: chunk.sourceDocumentId })
      .from(chunk)
      .where(eq(chunk.sourceDocumentId, relation!.childDocumentId));
    expect(childChunks).toHaveLength(1);
    expect(childChunks[0]!.sourceDocumentId).toBe(relation!.childDocumentId);
  });
});
