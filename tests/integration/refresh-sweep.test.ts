/**
 * Daily refresh floor + sweep behavior.
 *
 * Covers:
 *   1. Post-run bookkeeping on success: next_refresh_at jumps ~24h into
 *      the future after a completed run.
 *   2. Post-run bookkeeping on terminal failure: same — prevents the
 *      permanently-broken source from being re-enqueued every sweep tick.
 *   3. Sweep handler enqueues only sources whose next_refresh_at <= NOW().
 *   4. createCrawlSourceForCollection sets next_refresh_at in the near
 *      future so the first sweep picks new sources up promptly.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { crawlRun, crawlSource } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { enqueueRun, enqueueRunOrThrow } from "@/lib/sources/crawl-runs";
import { runRefreshSweep } from "@/lib/queue/refresh-sweep";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";

const DIM = 1536;
let fixtureServer: FixtureServer;

afterAll(async () => {
  if (fixtureServer) await fixtureServer.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, audit_log RESTART IDENTITY CASCADE`,
  );
  // Drain BullMQ state from prior tests.
  const schedulers = await crawlQueue().getJobSchedulers();
  for (const s of schedulers) await crawlQueue().removeJobScheduler(s.key);
  await crawlQueue().obliterate({ force: true });
});

async function bootstrap(): Promise<{ collectionSlug: string }> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "sweep-cred",
    apiKey: "sk-test-sweep-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "sweep-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({
    slug: "sweep-coll",
    name: "Sweep test",
    embeddingModelId: model.id,
  });
  return { collectionSlug: c.slug };
}

describe("daily refresh floor", () => {
  it("createCrawlSourceForCollection sets next_refresh_at within the next 30 minutes", async () => {
    const { collectionSlug } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: "https://example.com/insert",
      crawlType: "crawl",
      depth: 0,
    });
    const nowMs = Date.now();
    expect(source.nextRefreshAt.getTime()).toBeGreaterThanOrEqual(nowMs - 1_000);
    expect(source.nextRefreshAt.getTime()).toBeLessThanOrEqual(nowMs + 30 * 60_000 + 1_000);
  });

  it("post-run bookkeeping on success pushes next_refresh_at ~24h into the future", async () => {
    const { collectionSlug } = await bootstrap();
    fixtureServer = await startFixtureServer([
      { path: "/page", title: "p", bodyHtml: "<p>Hello world.</p>" },
    ]);
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: `${fixtureServer.url}/page`,
      crawlType: "crawl",
      depth: 0,
    });

    const run = await enqueueRunOrThrow(source.id);
    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });

    const [updated] = await db
      .select({ next: crawlSource.nextRefreshAt })
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    const nowMs = Date.now();
    // ≥ 24h - small slack, ≤ 24h + 30min jitter + small slack
    expect(updated?.next.getTime()).toBeGreaterThanOrEqual(nowMs + 24 * 60 * 60_000 - 2_000);
    expect(updated?.next.getTime()).toBeLessThanOrEqual(
      nowMs + 24 * 60 * 60_000 + 30 * 60_000 + 2_000,
    );
  });

  it("post-run bookkeeping on terminal failure also pushes next_refresh_at forward", async () => {
    const { collectionSlug } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: "https://example.com/fail",
      crawlType: "crawl",
      depth: 0,
    });

    const run = await enqueueRunOrThrow(source.id);
    // Force a failure by injecting a crawler that throws.
    await expect(
      processCrawlRun(run.id, {
        embeddingModelFactory: async () => deterministicEmbedder(DIM),
        runCrawl: async () => {
          throw new Error("simulated crawler failure");
        },
      }),
    ).rejects.toThrow(/simulated crawler failure/);

    // Run row should be in failed state.
    const [runRow] = await db
      .select()
      .from(crawlRun)
      .where(sql`id = ${run.id}`);
    expect(runRow?.status).toBe("failed");

    // next_refresh_at still got bumped — no infinite retry storm.
    const [updated] = await db
      .select({ next: crawlSource.nextRefreshAt })
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    const nowMs = Date.now();
    expect(updated?.next.getTime()).toBeGreaterThanOrEqual(nowMs + 24 * 60 * 60_000 - 2_000);
  });
});

describe("refresh sweep handler", () => {
  it("allows only one active run per source under concurrent enqueue attempts", async () => {
    const { collectionSlug } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: "https://example.com/race",
      crawlType: "crawl",
      depth: 0,
    });

    const results = await Promise.all([enqueueRun(source.id), enqueueRun(source.id)]);
    expect(results.filter(Boolean)).toHaveLength(1);

    const runs = await db.select().from(crawlRun);
    expect(runs).toHaveLength(1);
  });

  it("enqueues run-once jobs only for sources whose next_refresh_at <= NOW()", async () => {
    const { collectionSlug } = await bootstrap();

    // Three sources: two with next_refresh_at in the past, one in the future.
    const { source: stale1 } = await createCrawlSourceForCollection(collectionSlug, {
      url: "https://example.com/stale1",
      crawlType: "crawl",
      depth: 0,
    });
    const { source: stale2 } = await createCrawlSourceForCollection(collectionSlug, {
      url: "https://example.com/stale2",
      crawlType: "crawl",
      depth: 0,
    });
    const { source: fresh } = await createCrawlSourceForCollection(collectionSlug, {
      url: "https://example.com/fresh",
      crawlType: "crawl",
      depth: 0,
    });

    // Force the timestamps.
    await db.execute(
      sql`UPDATE crawl_source SET next_refresh_at = NOW() - interval '1 hour' WHERE id IN (${stale1.id}::uuid, ${stale2.id}::uuid)`,
    );
    await db.execute(
      sql`UPDATE crawl_source SET next_refresh_at = NOW() + interval '12 hours' WHERE id = ${fresh.id}::uuid`,
    );

    const { enqueued } = await runRefreshSweep();
    expect(enqueued).toBe(2);

    // One crawl_run row per enqueued source.
    const runs = await db.select().from(crawlRun);
    const enqueuedSourceIds = new Set(runs.map((r) => r.crawlSourceId));
    expect(enqueuedSourceIds.has(stale1.id)).toBe(true);
    expect(enqueuedSourceIds.has(stale2.id)).toBe(true);
    expect(enqueuedSourceIds.has(fresh.id)).toBe(false);
  });

  it("never enqueues manual (auto_refresh=false) sources even when overdue", async () => {
    const { collectionSlug } = await bootstrap();
    const { source: scheduled } = await createCrawlSourceForCollection(collectionSlug, {
      url: "https://example.com/scheduled",
      crawlType: "crawl",
      depth: 0,
    });
    const { source: manual } = await createCrawlSourceForCollection(collectionSlug, {
      url: "https://example.com/manual",
      crawlType: "crawl",
      depth: 0,
      autoRefresh: false,
    });

    // Both due in the past; only the scheduled one should be swept.
    await db.execute(sql`UPDATE crawl_source SET next_refresh_at = NOW() - interval '1 hour'`);

    const { enqueued } = await runRefreshSweep();
    expect(enqueued).toBe(1);

    const runs = await db.select().from(crawlRun);
    const enqueuedSourceIds = new Set(runs.map((r) => r.crawlSourceId));
    expect(enqueuedSourceIds.has(scheduled.id)).toBe(true);
    expect(enqueuedSourceIds.has(manual.id)).toBe(false);
  });

  it("does nothing when no source is overdue", async () => {
    const { collectionSlug } = await bootstrap();
    await createCrawlSourceForCollection(collectionSlug, {
      url: "https://example.com/never-stale",
      crawlType: "crawl",
      depth: 0,
    });
    // Push it into the future so the default jittered insert can't fire.
    await db.execute(sql`UPDATE crawl_source SET next_refresh_at = NOW() + interval '12 hours'`);

    const { enqueued } = await runRefreshSweep();
    expect(enqueued).toBe(0);
    const runs = await db.select().from(crawlRun);
    expect(runs.length).toBe(0);
  });
});
