/**
 * `listRecentFeedEntries` — the recency-listing query behind search_feeds.
 * Inserts `feed_entry` source_documents directly (no crawl run) and checks
 * date ordering plus since/until/category filters.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { dataSource, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { listRecentFeedEntries } from "@/lib/mcp/search-service";
import { FEED_PROVIDER } from "@oddly-even/kravla";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
});

async function setup() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "feed-search-cred",
    apiKey: "sk-test-feed-search-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "feed-search-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const col = await createCollection({
    slug: "feed-search-coll",
    name: "Feed search",
    embeddingModelId: model.id,
  });
  const [ds] = await db
    .insert(dataSource)
    .values({ collectionId: col.id, kind: "web", name: "feed", slug: "feed", config: {} })
    .returning({ id: dataSource.id });

  async function addEntry(input: {
    id: string;
    published: string;
    categories?: string[];
    title?: string;
  }) {
    await db.insert(sourceDocument).values({
      collectionId: col.id,
      dataSourceId: ds!.id,
      kind: "feed_entry",
      externalId: input.id,
      uri: `https://example.se/${input.id}`,
      title: input.title ?? input.id,
      mimeType: "text/html",
      rawText: `body of ${input.id}`,
      contentHash: Buffer.from(input.id),
      embeddingModelId: model.id,
      status: "ready",
      effectiveDate: new Date(input.published),
      metadata: {
        provider: FEED_PROVIDER,
        link: `https://example.se/${input.id}`,
        published: input.published,
        updated: null,
        author: "A",
        categories: input.categories ?? [],
        feedTitle: "Feed",
        feedUrl: "https://example.se/rss",
      },
    });
  }

  return { col, addEntry };
}

describe("listRecentFeedEntries", () => {
  it("orders by publish date, newest first", async () => {
    const { col, addEntry } = await setup();
    await addEntry({ id: "old", published: "2025-01-01T00:00:00.000Z" });
    await addEntry({ id: "new", published: "2025-06-03T00:00:00.000Z" });
    await addEntry({ id: "mid", published: "2025-03-01T00:00:00.000Z" });

    const rows = await listRecentFeedEntries([col.id], { topK: 10 });
    expect(rows.map((r) => r.source_url)).toEqual([
      "https://example.se/new",
      "https://example.se/mid",
      "https://example.se/old",
    ]);
  });

  it("applies since/until range and topK", async () => {
    const { col, addEntry } = await setup();
    await addEntry({ id: "jan", published: "2025-01-01T00:00:00.000Z" });
    await addEntry({ id: "jun", published: "2025-06-03T00:00:00.000Z" });
    await addEntry({ id: "mar", published: "2025-03-01T00:00:00.000Z" });

    const since = await listRecentFeedEntries([col.id], { since: "2025-02-01", topK: 10 });
    expect(since.map((r) => r.source_url)).toEqual([
      "https://example.se/jun",
      "https://example.se/mar",
    ]);

    const until = await listRecentFeedEntries([col.id], { until: "2025-02-01", topK: 10 });
    expect(until.map((r) => r.source_url)).toEqual(["https://example.se/jan"]);

    const limited = await listRecentFeedEntries([col.id], { topK: 1 });
    expect(limited).toHaveLength(1);
    expect(limited[0]!.source_url).toBe("https://example.se/jun");
  });

  it("filters by category", async () => {
    const { col, addEntry } = await setup();
    await addEntry({ id: "a", published: "2025-06-01T00:00:00.000Z", categories: ["sfs", "lag"] });
    await addEntry({ id: "b", published: "2025-06-02T00:00:00.000Z", categories: ["prop"] });

    const rows = await listRecentFeedEntries([col.id], { category: "sfs", topK: 10 });
    expect(rows.map((r) => r.source_url)).toEqual(["https://example.se/a"]);
  });
});
