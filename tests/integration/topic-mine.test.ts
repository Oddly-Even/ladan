/**
 * Space-topic mining end-to-end: seed a collection with crawled documents
 * (deterministic embedder), reconcile its Tier-2 tables, then mine topics and
 * assert the aggregate — topic rows whose docCounts partition the corpus,
 * per-document assignments, injected bilingual labels, and the signature gate
 * that turns an unchanged re-mine into a no-op.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { spaceTopic, spaceTopicDocument, topicMineState } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { mineTopicsForCollection, type TopicLabel } from "@/lib/topics/mine";
import { closeQueueConnections } from "@/lib/queue/queues";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";
import { reconcileCollection } from "../helpers/reconcile";

const DIM = 256;
const DOCS = 6;
let fixtureServer: FixtureServer;

afterAll(async () => {
  if (fixtureServer) await fixtureServer.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE space_topic, space_topic_document, topic_mine_state, collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
});

/** Deterministic labeler — no helper model in tests. */
const testLabeler = async (clusters: { key: string; samples: string[] }[]) =>
  new Map<string, TopicLabel>(
    clusters.map((c) => [c.key, { labelSv: `SV ${c.key}`, labelEn: `EN ${c.key}` }]),
  );

async function seedCollection(slug: string) {
  fixtureServer = await startFixtureServer(
    Array.from({ length: DOCS }, (_, i) => ({
      path: `/doc-${i}`,
      title: `Document ${i} about subject ${i % 2 === 0 ? "parking permits" : "school meals"}`,
      bodyHtml: `<p>Body text ${i}: ${"unique content ".repeat(i + 3)}${slug}</p>`,
    })),
  );
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({ slug, name: `Test ${slug}`, embeddingModelId: model.id });
  for (let i = 0; i < DOCS; i += 1) {
    const { source } = await createCrawlSourceForCollection(c.slug, {
      url: `${fixtureServer.url}/doc-${i}`,
      crawlType: "crawl",
      depth: 0,
    });
    const run = await enqueueRun(source.id);
    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });
  }
  await reconcileCollection(c.id);
  return c;
}

describe("topic mining", () => {
  it("mines a topic aggregate whose counts partition the corpus, then skips unchanged re-mines", async () => {
    const c = await seedCollection("topics-e2e");

    const first = await mineTopicsForCollection(c.id, {
      labelTopics: testLabeler,
      minDocs: 2,
    });
    expect(first.status).toBe("mined");
    expect(first.docs).toBe(DOCS);
    expect(first.topics).toBeGreaterThan(0);

    const topics = await db.select().from(spaceTopic).where(eq(spaceTopic.collectionId, c.id));
    expect(topics.length).toBe(first.topics);
    const topLevel = topics.filter((t) => t.depth === 0);
    expect(topLevel.length).toBeGreaterThan(0);
    // Top-level docCounts partition the corpus.
    expect(topLevel.reduce((sum, t) => sum + t.docCount, 0)).toBe(DOCS);
    // Injected bilingual labels landed.
    for (const topic of topics) {
      expect(topic.labelSv).toMatch(/^SV /);
      expect(topic.labelEn).toMatch(/^EN /);
      expect(topic.centroid.length).toBe(DIM);
    }

    // Every document is assigned exactly once (leaf-level membership).
    const assignments = await db.select().from(spaceTopicDocument);
    expect(assignments.length).toBe(DOCS);
    expect(new Set(assignments.map((a) => a.sourceDocumentId)).size).toBe(DOCS);

    // Signature gate: nothing changed ⇒ the re-mine is a skip, rows untouched.
    const second = await mineTopicsForCollection(c.id, {
      labelTopics: async () => {
        throw new Error("labeler must not run on an unchanged corpus");
      },
      minDocs: 2,
    });
    expect(second.status).toBe("skipped");
    const [state] = await db
      .select()
      .from(topicMineState)
      .where(eq(topicMineState.collectionId, c.id));
    expect(state?.docCount).toBe(DOCS);
  });

  it("clears topics for a space below the document floor", async () => {
    const c = await seedCollection("topics-tiny");
    // With the default floor (8 docs > 6 seeded), mining declares the space too
    // small: no topics, but the signature is stamped.
    const result = await mineTopicsForCollection(c.id, { labelTopics: testLabeler });
    expect(result.status).toBe("empty");
    const topics = await db.select().from(spaceTopic).where(eq(spaceTopic.collectionId, c.id));
    expect(topics.length).toBe(0);
    const [state] = await db
      .select()
      .from(topicMineState)
      .where(eq(topicMineState.collectionId, c.id));
    expect(state?.docCount).toBe(DOCS);
  });
});
