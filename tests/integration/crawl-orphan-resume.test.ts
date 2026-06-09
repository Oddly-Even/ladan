/**
 * Startup resume of crawl runs orphaned by a hard restart (deploy SIGKILL).
 * `resumeOrphanedRuns` re-enqueues a `queued`/`running` run whose BullMQ job is
 * gone or terminal, so the run continues (via `processCrawlRun`'s resume) instead
 * of waiting for the 2 h orphan ceiling + a fresh re-crawl. Live jobs and
 * terminal runs are left alone.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { crawlRun } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";
import { resumeOrphanedRuns } from "@/workers/start/crawl";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, audit_log RESTART IDENTITY CASCADE`,
  );
  await crawlQueue().obliterate({ force: true });
});

async function makeSource(slug: string, url: string) {
  const cred = await createProviderCredential({ kind: "openai", label: slug, apiKey: "sk-XXXX" });
  const model = await createEmbeddingModel({
    name: slug,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({ slug, name: slug, embeddingModelId: model.id });
  const { source } = await createCrawlSourceForCollection(c.slug, {
    url,
    crawlType: "crawl",
    depth: 0,
  });
  return source;
}

describe("resumeOrphanedRuns", () => {
  it("re-enqueues a running run whose job was lost", async () => {
    const source = await makeSource("orphan-a", "https://example.com/a");
    const run = await enqueueRun(source.id);
    await db.update(crawlRun).set({ status: "running" }).where(eq(crawlRun.id, run.id));
    // Simulate the deploy SIGKILL: the job is gone but the run is still running.
    await (await crawlQueue().getJob(`run-${run.id}`))?.remove();
    expect(await crawlQueue().getJob(`run-${run.id}`)).toBeUndefined();

    await resumeOrphanedRuns();

    const job = await crawlQueue().getJob(`run-${run.id}`);
    expect(job).toBeDefined();
    expect(job?.data.runId).toBe(run.id);
  });

  it("leaves a run with a live job untouched", async () => {
    const source = await makeSource("orphan-b", "https://example.com/b");
    const run = await enqueueRun(source.id); // job is waiting
    await db.update(crawlRun).set({ status: "running" }).where(eq(crawlRun.id, run.id));

    await resumeOrphanedRuns();

    // Still exactly one job for this run, in a live state.
    const job = await crawlQueue().getJob(`run-${run.id}`);
    expect(job).toBeDefined();
    expect(["waiting", "active", "delayed", "prioritized"]).toContain(await job!.getState());
  });

  it("does not re-enqueue a terminal run", async () => {
    const source = await makeSource("orphan-c", "https://example.com/c");
    const run = await enqueueRun(source.id);
    await db.update(crawlRun).set({ status: "completed" }).where(eq(crawlRun.id, run.id));
    await (await crawlQueue().getJob(`run-${run.id}`))?.remove();

    await resumeOrphanedRuns();

    expect(await crawlQueue().getJob(`run-${run.id}`)).toBeUndefined();
  });
});
