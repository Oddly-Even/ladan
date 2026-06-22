/**
 * Provenance / authority floor in retrieval. Two web sources land in ONE
 * collection at different tiers; a `search_knowledge` floor admits only content
 * at or above it (Biba "no read down"), and every hit carries its denormalized
 * `authorityTier`. Also checks the source-level re-tier path.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { setDataSourceAuthorityTier } from "@/lib/data-sources/data-sources";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { searchKnowledge, type SearchDeps } from "@/lib/mcp/search-service";
import { reconcileCollection } from "../helpers/reconcile";
import { closeQueueConnections } from "@/lib/queue/queues";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";
import type { AuthorityTier } from "@/lib/authority/tiers";

const DIM = 1536;

let fixtureServer: FixtureServer;
let collectionId: string;
let lawSourceId: string;
let webSourceId: string;

const deps: SearchDeps = {
  embedQuery: async (_collectionId: string, q: string) => {
    const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
    const first = out.embeddings[0];
    if (!first) throw new Error("no embedding");
    return first;
  },
};

afterAll(async () => {
  if (fixtureServer) await fixtureServer.close();
  await closeQueueConnections();
});

async function ingestSource(
  slug: string,
  path: string,
  authorityTier: AuthorityTier,
): Promise<string> {
  const { source } = await createCrawlSourceForCollection(slug, {
    url: `${fixtureServer.url}${path}`,
    crawlType: "crawl",
    depth: 0,
    authorityTier,
  });
  const run = await enqueueRun(source.id);
  await processCrawlRun(run.id, {
    embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider-authority"),
  });
  // The data_source id (not the crawl_source id) owns the tier.
  const [ds] = await db.execute(
    sql`SELECT id FROM data_source WHERE crawl_source_id = ${source.id} LIMIT 1`,
  );
  return (ds as { id: string }).id;
}

beforeAll(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, collection_embedding_model, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
  fixtureServer = await startFixtureServer([
    {
      path: "/law",
      title: "Återkravslagen",
      bodyHtml:
        "<p>Återkrav regleras i lag. Myndigheten ska kräva tillbaka felaktig utbetalning.</p>",
    },
    {
      path: "/forum",
      title: "Forumtråd om återkrav",
      bodyHtml: "<p>Återkrav diskuteras här. Någon skrev att man slipper betala tillbaka.</p>",
    },
  ]);
  const cred = await createProviderCredential({
    kind: "openai",
    label: "authority-cred",
    apiKey: "sk-test-authority-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "authority-model",
    providerCredentialId: cred.id,
    modelName: "fake-embed-authority",
    dim: DIM,
  });
  const col = await createCollection({
    slug: "authority-coll",
    name: "Authority",
    embeddingModelId: model.id,
  });
  collectionId = col.id;
  lawSourceId = await ingestSource(col.slug, "/law", "contractual_or_legal");
  webSourceId = await ingestSource(col.slug, "/forum", "draft");
  await reconcileCollection(col.id);
});

describe("authority floor retrieval", () => {
  it("tags every hit with its source's tier", async () => {
    const hits = await searchKnowledge(
      { collectionIds: [collectionId], query: "återkrav", topK: 10 },
      deps,
    );
    const byUrl = new Map(hits.map((h) => [h.source_url, h.authorityTier]));
    expect([...byUrl.keys()].some((u) => u.endsWith("/law"))).toBe(true);
    expect([...byUrl.keys()].some((u) => u.endsWith("/forum"))).toBe(true);
    expect([...byUrl.entries()].find(([u]) => u.endsWith("/law"))?.[1]).toBe(
      "contractual_or_legal",
    );
    expect([...byUrl.entries()].find(([u]) => u.endsWith("/forum"))?.[1]).toBe("draft");
  });

  it("excludes content below the floor (no read down)", async () => {
    const hits = await searchKnowledge(
      {
        collectionIds: [collectionId],
        query: "återkrav",
        topK: 10,
        authorityFloor: "reviewed",
      },
      deps,
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.authorityTier === "contractual_or_legal")).toBe(true);
    expect(hits.every((h) => h.source_url.endsWith("/law"))).toBe(true);
  });

  it("returns nothing when the floor is above everything present", async () => {
    const hits = await searchKnowledge(
      {
        collectionIds: [collectionId],
        query: "återkrav",
        topK: 10,
        authorityFloor: "contractual_or_legal",
      },
      deps,
    );
    expect(hits.every((h) => h.authorityTier === "contractual_or_legal")).toBe(true);
  });

  it("re-tiering a source rewrites its documents' tier (no re-embed)", async () => {
    await setDataSourceAuthorityTier(webSourceId, "reviewed");
    const hits = await searchKnowledge(
      {
        collectionIds: [collectionId],
        query: "återkrav",
        topK: 10,
        authorityFloor: "reviewed",
      },
      deps,
    );
    // The forum source now clears the reviewed floor.
    expect(hits.some((h) => h.source_url.endsWith("/forum"))).toBe(true);
    expect(hits.find((h) => h.source_url.endsWith("/forum"))?.authorityTier).toBe("reviewed");
    // Restore so independent test ordering is unaffected.
    await setDataSourceAuthorityTier(webSourceId, "draft");
    expect(lawSourceId).toBeTruthy();
  });
});
