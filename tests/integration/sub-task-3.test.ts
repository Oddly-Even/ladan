/**
 * Sub-task 3 acceptance: end-to-end crawl → chunk → embed → persist pipeline.
 *
 * "Done when" (from the plan):
 *   1. POST source + run → status=completed, pagesCount >= 1
 *   2. rows exist in `chunk` AND `chunk_embedding_{dim}`
 *   3. CrawlSource with `updateIntervalMinutes` set registers a repeatable
 *      BullMQ job; with `null` it does not.
 */
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRun, loadRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import {
  cancelRepeating,
  closeQueueConnections,
  crawlQueue,
} from "@/lib/queue/queues";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";

const DIM = 1536;
let fixtureServer: FixtureServer;

beforeAll(async () => {
  fixtureServer = await startFixtureServer([
    {
      path: "/sundsvall-public",
      title: "Sundsvalls kommun — öppettider",
      bodyHtml:
        "<p>Stadshuset har öppet måndag till fredag, klockan 08:00 till 17:00. Lördagar och söndagar är stadshuset stängt.</p>" +
        "<p>Telefonväxeln nås på 060-19 10 00 under kontorstid.</p>",
    },
  ]);
});

afterAll(async () => {
  await fixtureServer.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  // CASCADE follows the chunk_embedding_{dim} FK on chunk(id) so we don't
  // need to truncate those tables explicitly — and skipping that branch
  // means the test file works in isolation (when no embedding-model has
  // yet been registered and chunk_embedding_{dim} doesn't exist).
  await db.execute(
    sql`TRUNCATE collection, embedding_model, provider_credential, crawl_source, crawl_run, page, chunk RESTART IDENTITY CASCADE`,
  );
  // Redis state survives DB truncate — drop any stale schedulers from prior tests.
  const schedulers = await crawlQueue().getJobSchedulers();
  for (const s of schedulers) {
    await crawlQueue().removeJobScheduler(s.key);
  }
});

async function bootstrap(): Promise<{ collectionSlug: string; embeddingModelId: string }> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Test",
    apiKey: "sk-test-deadbeef-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "Test embeddings",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({
    slug: "sundsvall-public-test",
    name: "Sundsvall public (test)",
    embeddingModelId: model.id,
  });
  return { collectionSlug: c.slug, embeddingModelId: model.id };
}

describe("sub-task 3: crawl ingestion pipeline", () => {
  it("crawls one URL → chunks → embeds → persists page + chunk + chunk_embedding rows", async () => {
    const { collectionSlug } = await bootstrap();

    const source = await createCrawlSourceForCollection(collectionSlug, {
      url: `${fixtureServer.url}/sundsvall-public`,
      crawlType: "crawl",
      depth: 0,
      updateIntervalMinutes: null,
    });

    const run = await enqueueRun(source.id);
    expect(run.status).toBe("queued");

    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });

    const completed = await loadRun(run.id);
    expect(completed?.status).toBe("completed");
    expect(completed?.pagesCount).toBeGreaterThanOrEqual(1);

    const pageRows = await db.execute(sql`SELECT id, url, title FROM page`);
    expect(pageRows.length).toBe(1);
    expect((pageRows[0] as { url: string }).url).toBe(`${fixtureServer.url}/sundsvall-public`);

    const chunkRows = await db.execute(sql`SELECT id, chunk_no FROM chunk ORDER BY chunk_no`);
    expect(chunkRows.length).toBeGreaterThan(0);

    const embRows = await db.execute(
      sql`SELECT chunk_id, embedding_model_id FROM ${sql.raw(`chunk_embedding_${DIM}`)}`,
    );
    expect(embRows.length).toBe(chunkRows.length);
  });

  it("skips re-chunking when content_hash is unchanged (idempotent re-crawl)", async () => {
    const { collectionSlug } = await bootstrap();
    const source = await createCrawlSourceForCollection(collectionSlug, {
      url: `${fixtureServer.url}/sundsvall-public`,
      crawlType: "crawl",
      depth: 0,
      updateIntervalMinutes: null,
    });

    // First run — writes chunks.
    const r1 = await enqueueRun(source.id);
    await processCrawlRun(r1.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });
    const chunkRowsAfter1 = await db.execute(sql`SELECT id FROM chunk`);
    expect(chunkRowsAfter1.length).toBeGreaterThan(0);
    const firstChunkIds = (chunkRowsAfter1 as unknown as { id: string }[])
      .map((r) => r.id)
      .sort();

    // Second run on the same URL with same content — chunks should NOT be replaced.
    const r2 = await enqueueRun(source.id);
    await processCrawlRun(r2.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });
    const chunkRowsAfter2 = await db.execute(sql`SELECT id FROM chunk`);
    const secondChunkIds = (chunkRowsAfter2 as unknown as { id: string }[])
      .map((r) => r.id)
      .sort();
    expect(secondChunkIds).toEqual(firstChunkIds);
  });

  it("registers a BullMQ repeatable job when updateIntervalMinutes is set, and none when null", async () => {
    const { collectionSlug } = await bootstrap();

    const scheduled = await createCrawlSourceForCollection(collectionSlug, {
      url: `${fixtureServer.url}/sundsvall-public`,
      crawlType: "crawl",
      depth: 0,
      updateIntervalMinutes: 60,
    });

    const manualOnly = await createCrawlSourceForCollection(collectionSlug, {
      url: `${fixtureServer.url}/sundsvall-public?other`,
      crawlType: "crawl",
      depth: 0,
      updateIntervalMinutes: null,
    });

    const schedulers = await crawlQueue().getJobSchedulers();
    const forScheduled = schedulers.filter((s) => s.key.includes(scheduled.id));
    const forManual = schedulers.filter((s) => s.key.includes(manualOnly.id));
    expect(forScheduled.length).toBe(1);
    expect(forScheduled[0]?.every).toBe(60 * 60_000);
    expect(forManual.length).toBe(0);

    // Cleanup so the next test isn't surprised by lingering schedulers.
    await cancelRepeating(scheduled.id);
  });
});
