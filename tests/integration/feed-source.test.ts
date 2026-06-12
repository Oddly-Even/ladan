/**
 * Feed source persistence through `processCrawlRun` (crawlType="feed").
 *
 *   1. Entries are stored as `source_document.kind = 'feed_entry'` with the
 *      entry link as the citable `uri` and the guid as `external_id`.
 *   2. A feed is a sliding window: an entry that drops out of a later run's
 *      item set is NOT pruned — unlike a web crawl.
 *
 * Driven through `deps.runCrawl` so the test streams a fixed entry set
 * without a live feed server (the parser/runner is covered separately in
 * feed-runner.test.ts).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import type { CrawlPage } from "@oddly-even/kravla";
import { FEED_PROVIDER } from "@oddly-even/kravla";
import { closeQueueConnections } from "@/lib/queue/queues";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
});

async function setupFeedSource() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "feed-cred",
    apiKey: "sk-test-feed-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "feed-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const col = await createCollection({
    slug: "feed-coll",
    name: "Feed",
    embeddingModelId: model.id,
  });
  const { source } = await createCrawlSourceForCollection(col.slug, {
    url: "http://feed.example.test/rss",
    crawlType: "feed",
    depth: 0,
  });
  return { col, source };
}

function feedEntry(id: string, link: string, title: string, body: string): CrawlPage {
  return {
    url: id,
    title,
    rawText: body,
    etag: null,
    lastModified: null,
    publishedAt: null,
    modifiedAt: null,
    dateSources: null,
    fetchedAt: new Date().toISOString(),
    fileLinks: [],
    metadata: {
      provider: FEED_PROVIDER,
      link,
      published: null,
      updated: null,
      author: null,
      categories: [],
      feedTitle: "Feed",
      feedUrl: "http://feed.example.test/rss",
    },
  };
}

async function runWith(sourceId: string, entries: CrawlPage[]): Promise<void> {
  const run = await enqueueRunOrThrow(sourceId);
  await processCrawlRun(run.id, {
    embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    runCrawl: async (input) => {
      for (const p of entries) await input.onPage?.(p);
      return {
        okCount: entries.length,
        unchangedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        skippedByContentType: 0,
        robots: null,
      };
    },
  });
}

async function entryRows(
  sourceId: string,
): Promise<{ external_id: string; uri: string; kind: string }[]> {
  const rows = await db.execute(sql`
    SELECT sd.external_id, sd.uri, sd.kind
    FROM source_document sd
    INNER JOIN data_source ds ON ds.id = sd.data_source_id
    WHERE ds.crawl_source_id = ${sourceId}
    ORDER BY sd.external_id
  `);
  return rows as unknown as { external_id: string; uri: string; kind: string }[];
}

describe("feed source", () => {
  it("stores entries as feed_entry with the link as uri", async () => {
    const { source } = await setupFeedSource();
    await runWith(source.id, [
      feedEntry("guid-1", "http://feed.example.test/a", "A", "Body A"),
      feedEntry("guid-2", "http://feed.example.test/b", "B", "Body B"),
    ]);

    const rows = await entryRows(source.id);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.kind === "feed_entry")).toBe(true);
    expect(rows[0]).toMatchObject({ external_id: "guid-1", uri: "http://feed.example.test/a" });
    expect(rows[1]).toMatchObject({ external_id: "guid-2", uri: "http://feed.example.test/b" });
  });

  it("keeps entries that scroll out of the feed window (no prune)", async () => {
    const { source } = await setupFeedSource();
    await runWith(source.id, [
      feedEntry("guid-1", "http://feed.example.test/a", "A", "Body A"),
      feedEntry("guid-2", "http://feed.example.test/b", "B", "Body B"),
    ]);

    // Second run only carries the newer entry — guid-1 has scrolled off.
    await runWith(source.id, [feedEntry("guid-2", "http://feed.example.test/b", "B", "Body B")]);

    const rows = await entryRows(source.id);
    expect(rows.map((r) => r.external_id)).toEqual(["guid-1", "guid-2"]);
  });
});
