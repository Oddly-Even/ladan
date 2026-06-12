/**
 * Unlinking a source from a collection while a crawl run is in flight.
 *
 * The run freezes its (collection, model, data_source) target list at start.
 * An unlink mid-run deletes that collection's data_source, so every later
 * page write to it fails with an FK violation — and, because targets sharing
 * a model are processed serially, used to poison the surviving targets'
 * writes too (every page after the unlink ended up indexing_error and the
 * remaining collection stopped receiving documents).
 *
 * Covers:
 *   1. Unlink of ONE of two collections mid-run: the dead target is dropped,
 *      every page still indexes into the surviving collection, no
 *      indexing_error rows.
 *   2. Unlink of the ONLY collection mid-run (source cascade-deleted): the
 *      run aborts gracefully instead of erroring page by page.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { crawlRun, crawlRunPage, dataSource, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import {
  createCrawlSourceForCollection,
  linkExistingCrawlSourceToCollection,
  unlinkSourceFromCollection,
} from "@/lib/sources/crawl-sources";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 1536;
const BASE = "https://example.com";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, collection_source, data_source, source_document, chunk, audit_log RESTART IDENTITY CASCADE`,
  );
  await crawlQueue().obliterate({ force: true });
});

async function bootstrap() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "unlink-race-cred",
    apiKey: "sk-test-unlink-race-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "unlink-race-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const collA = await createCollection({
    slug: "coll-a",
    name: "Collection A",
    embeddingModelId: model.id,
  });
  const collB = await createCollection({
    slug: "coll-b",
    name: "Collection B",
    embeddingModelId: model.id,
  });
  return { model, collA, collB };
}

function page(path: string) {
  return {
    url: `${BASE}${path}`,
    title: `Title ${path}`,
    rawText: `body text for ${path}`,
    etag: null,
    lastModified: null,
    publishedAt: null,
    modifiedAt: null,
    dateSources: null,
    fetchedAt: new Date().toISOString(),
    fileLinks: [],
  };
}

const outcome = (okCount: number) => ({
  okCount,
  unchangedCount: 0,
  failedCount: 0,
  skippedCount: 0,
  skippedByContentType: 0,
});

describe("unlink during a running crawl", () => {
  it("drops the unlinked collection's target and keeps indexing into the rest", async () => {
    const { collA, collB } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(
      collA.slug,
      { url: BASE, crawlType: "crawl", depth: 1 },
      { canonicalize: false },
    );
    await linkExistingCrawlSourceToCollection(collB.slug, source.id);

    const run = await enqueueRun(source.id);
    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
      runCrawl: async (input) => {
        await input.onPage?.(page("/one"));
        // Operator unlinks collection B while the crawl is mid-flight —
        // deletes B's data_source out from under the frozen target list.
        const result = await unlinkSourceFromCollection(collB.slug, source.id);
        expect(result.kind).toBe("unlinked");
        await input.onPage?.(page("/two"));
        await input.onPage?.(page("/three"));
        return outcome(3);
      },
    });

    const pages = await db
      .select({ url: crawlRunPage.url, status: crawlRunPage.status })
      .from(crawlRunPage)
      .where(eq(crawlRunPage.crawlRunId, run.id));
    expect(pages.map((p) => p.status)).toEqual(["indexed", "indexed", "indexed"]);

    const [runRow] = await db
      .select({ status: crawlRun.status })
      .from(crawlRun)
      .where(eq(crawlRun.id, run.id));
    expect(runRow?.status).toBe("completed");

    // Collection A received every page, including the ones after the unlink.
    const docsA = await db
      .select({ url: sourceDocument.externalId })
      .from(sourceDocument)
      .where(eq(sourceDocument.collectionId, collA.id));
    expect(docsA.map((d) => d.url).sort()).toEqual([`${BASE}/one`, `${BASE}/three`, `${BASE}/two`]);

    // Collection B's data_source (and its documents) are gone.
    const dsB = await db.select().from(dataSource).where(eq(dataSource.collectionId, collB.id));
    expect(dsB).toEqual([]);
  });

  it("aborts gracefully when the only collection is unlinked mid-run", async () => {
    const { collA } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(
      collA.slug,
      { url: BASE, crawlType: "crawl", depth: 1 },
      { canonicalize: false },
    );

    const run = await enqueueRun(source.id);
    let abortedAfterDeadTarget = false;
    // Unlinking the last collection cascade-deletes the source and the run
    // row itself; the in-flight run must stop instead of failing every page.
    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
      runCrawl: async (input) => {
        await input.onPage?.(page("/one"));
        const result = await unlinkSourceFromCollection(collA.slug, source.id);
        expect(result.kind).toBe("unlinked-and-deleted");
        await input.onPage?.(page("/two"));
        abortedAfterDeadTarget = input.signal?.aborted ?? false;
        await input.onPage?.(page("/three"));
        return outcome(3);
      },
    });

    expect(abortedAfterDeadTarget).toBe(true);
    const docs = await db.select().from(sourceDocument);
    expect(docs).toEqual([]);
  });
});
