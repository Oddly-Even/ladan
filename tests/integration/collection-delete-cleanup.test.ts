/**
 * `deleteCollectionBySlug` cleanup — deleting a knowledge space must not
 * strand what the FK cascade alone can't reach:
 *
 *   1. Crawl sources whose ONLY link was the deleted collection are deleted
 *      (same semantics as `unlinkSourceFromCollection`'s last-link path) —
 *      otherwise the refresh sweep keeps scheduling runs that fail forever
 *      and /open-data keeps listing "installed" catalog sources that crawl
 *      into nothing. Their polymorphic `resource_tag` rows go with them.
 *   2. Crawl sources shared with another collection (URL dedup) survive.
 *   3. Uploaded files are deleted through the file service (S3 objects with
 *      the rows), not the bare cascade.
 *   4. The collection's own tags and paired endpoint are removed.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  collection,
  collectionSource,
  crawlSource,
  mcpServer,
  resourceTag,
  uploadedFile,
} from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { deleteCollectionBySlug } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { addResourceTags } from "@/lib/resource-tags";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register templates (collection create pairs a knowledge endpoint).
import "@/mcp-templates";
import { seedCollectionWithEndpoint as createCollectionWithPairedMcp } from "../helpers/seed-collection";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, uploaded_file, resource_tag, audit_log RESTART IDENTITY CASCADE`,
  );
});

async function seedModel() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "del-cleanup-cred",
    apiKey: "sk-test-del-cleanup",
  });
  return createEmbeddingModel({
    name: "del-cleanup-model",
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: DIM,
  });
}

describe("deleteCollectionBySlug cleanup", () => {
  it("deletes solely-linked crawl sources (and their tags), keeps shared ones, removes files", async () => {
    const model = await seedModel();
    const { collection: colA } = await createCollectionWithPairedMcp({
      slug: "del-a",
      name: "Del A",
      embeddingModelId: model.id,
    });
    const { collection: colB } = await createCollectionWithPairedMcp({
      slug: "del-b",
      name: "Del B",
      embeddingModelId: model.id,
    });

    // S1: linked only to A. S2: linked to A and B (URL dedup reuses the row).
    const { source: s1 } = await createCrawlSourceForCollection("del-a", {
      url: "https://only-a.example.se",
      crawlType: "crawl",
      depth: 0,
    });
    const { source: s2 } = await createCrawlSourceForCollection("del-a", {
      url: "https://shared.example.se",
      crawlType: "crawl",
      depth: 0,
    });
    await createCrawlSourceForCollection("del-b", {
      url: "https://shared.example.se",
      crawlType: "crawl",
      depth: 0,
    });

    await addResourceTags([
      {
        resourceType: "crawl_source",
        resourceId: s1.id,
        key: "catalog:test-entry",
        label: "Test entry",
        kind: "system",
      },
    ]);

    // A collection-owned file; the bogus storage key is fine — the S3 delete
    // is best-effort by design (warns, never fails the teardown).
    await db.insert(uploadedFile).values({
      collectionId: colA.id,
      name: "doc.txt",
      mimeType: "text/plain",
      sizeBytes: 10,
      status: "ready",
      embeddingModelId: model.id,
      storageKey: "test/del-cleanup-doc.txt",
    });

    const deletedId = await deleteCollectionBySlug("del-a");
    expect(deletedId).toBe(colA.id);

    // Solely-linked source is gone, tags included.
    const s1Rows = await db.select().from(crawlSource).where(eq(crawlSource.id, s1.id));
    expect(s1Rows.length).toBe(0);
    const s1Tags = await db
      .select()
      .from(resourceTag)
      .where(and(eq(resourceTag.resourceType, "crawl_source"), eq(resourceTag.resourceId, s1.id)));
    expect(s1Tags.length).toBe(0);

    // Shared source survives with its B link intact.
    const s2Rows = await db.select().from(crawlSource).where(eq(crawlSource.id, s2.id));
    expect(s2Rows.length).toBe(1);
    const s2Links = await db
      .select()
      .from(collectionSource)
      .where(eq(collectionSource.crawlSourceId, s2.id));
    expect(s2Links.map((l) => l.collectionId)).toEqual([colB.id]);

    // Files, collection tags, collection, and paired endpoint are gone.
    const files = await db
      .select()
      .from(uploadedFile)
      .where(eq(uploadedFile.collectionId, colA.id));
    expect(files.length).toBe(0);
    const colTags = await db
      .select()
      .from(resourceTag)
      .where(and(eq(resourceTag.resourceType, "collection"), eq(resourceTag.resourceId, colA.id)));
    expect(colTags.length).toBe(0);
    const cols = await db.select().from(collection).where(eq(collection.id, colA.id));
    expect(cols.length).toBe(0);
    // A configured endpoint over the space SURVIVES. It is hand-made now, not
    // paired: deleting a collection must not silently delete an operator's
    // endpoint. It simply materializes no collection-bearing tools any more.
    const endpoints = await db
      .select()
      .from(mcpServer)
      .where(eq(mcpServer.slug, "knowledge-del-a"));
    expect(endpoints.length).toBe(1);
  });
});
