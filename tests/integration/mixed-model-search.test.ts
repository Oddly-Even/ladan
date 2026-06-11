/**
 * Mixed-model retrieval: a single search over collections pinned to DIFFERENT
 * embedding models. The search service groups the targets by model, embeds the
 * query once per group (each group's probe collection id reaches the
 * deps.embedQuery seam, so the test returns the right-dimension vector per
 * group), kNNs each group's Tier-2 tables with its own vector, and merges the
 * per-group rankings by rank (RRF) — never by raw cosine. Verifies:
 *
 *   1. Broad mode returns expanded hits from BOTH collections.
 *   2. Precise mode (hybrid dense + keyword) returns chunk hits from both.
 *   3. `kNNOverCollections` (the structured-projection escape hatch) spans
 *      both collections too.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { kNNOverCollections, searchKnowledge, type SearchDeps } from "@/lib/mcp/search-service";
import { reconcileCollection } from "../helpers/reconcile";
import { closeQueueConnections } from "@/lib/queue/queues";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";

const DIM_A = 1536;
const DIM_B = 768;

let fixtureServer: FixtureServer;
let collectionA: { id: string };
let collectionB: { id: string };

afterAll(async () => {
  if (fixtureServer) await fixtureServer.close();
  await closeQueueConnections();
});

/** Per-group query embedder: the probe collection id picks the model's dim. */
function mixedEmbedQuery(dimByCollectionId: Map<string, number>): SearchDeps {
  return {
    embedQuery: async (collectionId: string, q: string) => {
      const dim = dimByCollectionId.get(collectionId);
      if (!dim) throw new Error(`unexpected probe collection ${collectionId}`);
      const out = await deterministicEmbedder(dim).doEmbed({ values: [q] });
      const first = out.embeddings[0];
      if (!first) throw new Error("no embedding");
      return first;
    },
  };
}

async function ingest(slug: string, path: string, dim: number) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: `fake-embed-${dim}`,
    dim,
  });
  const c = await createCollection({ slug, name: `Test ${slug}`, embeddingModelId: model.id });
  const { source } = await createCrawlSourceForCollection(c.slug, {
    url: `${fixtureServer.url}${path}`,
    crawlType: "crawl",
    depth: 0,
  });
  const run = await enqueueRun(source.id);
  await processCrawlRun(run.id, {
    embeddingModelFactory: async () => deterministicEmbedder(dim, `provider-${slug}`),
  });
  await reconcileCollection(c.id);
  return c;
}

beforeAll(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, collection_embedding_model, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
  fixtureServer = await startFixtureServer([
    {
      path: "/a",
      title: "Bygglov",
      bodyHtml: "<p>Bygglov ansöker du via kommunens e-tjänst. Avgiften beror på åtgärden.</p>",
    },
    {
      path: "/b",
      title: "Förskoleplats",
      bodyHtml: "<p>Förskoleplats ansöker du via barnomsorgens portal senast i mars.</p>",
    },
  ]);
  collectionA = await ingest("mixed-a", "/a", DIM_A);
  collectionB = await ingest("mixed-b", "/b", DIM_B);
});

describe("mixed-model search", () => {
  it("broad mode returns hits from both collections, rank-fused across models", async () => {
    const dims = new Map([
      [collectionA.id, DIM_A],
      [collectionB.id, DIM_B],
    ]);
    const hits = await searchKnowledge(
      {
        collectionIds: [collectionA.id, collectionB.id],
        query: "ansöker",
        topK: 8,
      },
      mixedEmbedQuery(dims),
    );
    const urls = hits.map((h) => h.source_url);
    expect(urls.some((u) => u.endsWith("/a"))).toBe(true);
    expect(urls.some((u) => u.endsWith("/b"))).toBe(true);
    // Fused scores are RRF contributions — bounded by sum over lists of 1/(60+1).
    for (const h of hits) {
      expect(h.score).toBeGreaterThan(0);
      expect(h.score).toBeLessThan(1);
    }
  });

  it("precise mode (hybrid) returns chunk hits from both collections", async () => {
    const dims = new Map([
      [collectionA.id, DIM_A],
      [collectionB.id, DIM_B],
    ]);
    const hits = await searchKnowledge(
      {
        collectionIds: [collectionA.id, collectionB.id],
        query: "ansöker",
        topK: 8,
        expand: false,
      },
      mixedEmbedQuery(dims),
    );
    const urls = hits.map((h) => h.source_url);
    expect(urls.some((u) => u.endsWith("/a"))).toBe(true);
    expect(urls.some((u) => u.endsWith("/b"))).toBe(true);
    expect(hits.every((h) => h.expanded !== true)).toBe(true);
  });

  it("kNNOverCollections spans both collections", async () => {
    const dims = new Map([
      [collectionA.id, DIM_A],
      [collectionB.id, DIM_B],
    ]);
    const rows = await kNNOverCollections(
      [collectionA.id, collectionB.id],
      "ansöker",
      8,
      mixedEmbedQuery(dims),
    );
    const titles = rows.map((r) => r.title);
    expect(titles).toContain("Bygglov");
    expect(titles).toContain("Förskoleplats");
  });
});
