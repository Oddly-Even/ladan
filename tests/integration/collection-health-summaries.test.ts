/**
 * `collectionHealthSummaries` — the per-collection "needs attention" counts
 * behind the dashboard banner and the collections-list badge.
 *
 * Covers the paused regression: a paused auto-refresh source whose
 * next_refresh_at has drifted into the past must NOT count as "overdue"
 * (the refresh sweep deliberately skips paused sources, so the drift is
 * expected, not a missed sweep).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { crawlSource } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { collectionHealthSummaries } from "@/lib/health/aggregates";

const DIM = 1536;

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, provider_credential, crawl_source, crawl_run, data_source RESTART IDENTITY CASCADE`,
  );
});

async function bootstrap(): Promise<{ collectionId: string; collectionSlug: string }> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "health-cred",
    apiKey: "sk-test-health-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "health-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({
    slug: "health-coll",
    name: "Health test",
    embeddingModelId: model.id,
  });
  return { collectionId: c.id, collectionSlug: c.slug };
}

describe("collectionHealthSummaries — paused sources", () => {
  it("does not count a paused source as needing attention, even with a stale next_refresh_at", async () => {
    const { collectionId, collectionSlug } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: "https://example.com/paused",
      crawlType: "crawl",
      depth: 0,
    });

    await db
      .update(crawlSource)
      .set({
        paused: true,
        autoRefresh: true,
        nextRefreshAt: new Date(Date.now() - 48 * 60 * 60_000),
      })
      .where(eq(crawlSource.id, source.id));

    const paused = await collectionHealthSummaries([collectionId]);
    expect(paused.get(collectionId)).toEqual({ needAttention: 0, total: 1 });

    // Control: the same stale source, un-paused, IS overdue and counts.
    await db.update(crawlSource).set({ paused: false }).where(eq(crawlSource.id, source.id));

    const unpaused = await collectionHealthSummaries([collectionId]);
    expect(unpaused.get(collectionId)).toEqual({ needAttention: 1, total: 1 });
  });
});
