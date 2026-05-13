/**
 * Sub-task 4 acceptance: MCP server + `search_knowledge` tool.
 *
 * Tests run in-process via the SDK's `InMemoryTransport.createLinkedPair()`,
 * which gives us a real Client ↔ Server channel without HTTP — the
 * route-handler bearer-auth path is tested separately (proxy.ts unit
 * tests) since it's just header-forwarding.
 *
 * "Done when" criteria from the plan:
 *   1. tools/list returns exactly `search_knowledge` matching the golden.
 *   2. tools/call returns ≥1 chunk whose source_url is on the crawled domain.
 *   3. Response is JSON-in-text under 3.5 KB.
 *   4. Collection-scope invariant: search in Collection A never returns
 *      chunks from a source not in A's collection_source rows.
 *   5. Embedding-model-isolation invariant: queries through model A's
 *      Collection only see model A's vectors, never another model's.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { createMcpServer } from "@/lib/mcp/server";
import { closeQueueConnections } from "@/lib/queue/queues";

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
    sql`TRUNCATE collection, embedding_model, provider_credential, crawl_source, crawl_run, page, chunk RESTART IDENTITY CASCADE`,
  );
});

async function bootstrapWithIngestedContent(
  slug: string,
  bodyHtml: string,
  modelLabel = "M",
): Promise<{ collectionId: string; embeddingModelId: string; sourceDomain: string }> {
  fixtureServer = await startFixtureServer([
    { path: "/page", title: `Page for ${slug}`, bodyHtml },
  ]);

  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-${modelLabel}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-${modelLabel}`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({
    slug,
    name: `Test ${slug}`,
    embeddingModelId: model.id,
  });
  const source = await createCrawlSourceForCollection(c.slug, {
    url: `${fixtureServer.url}/page`,
    crawlType: "crawl",
    depth: 0,
    updateIntervalMinutes: null,
  });
  const run = await enqueueRun(source.id);
  await processCrawlRun(run.id, {
    embeddingModelFactory: async () => deterministicEmbedder(DIM, `provider-${modelLabel}`),
  });

  return { collectionId: c.id, embeddingModelId: model.id, sourceDomain: new URL(fixtureServer.url).host };
}

type CallToolText = { content: Array<{ type: string; text?: string }> };

function textPayload(result: unknown): string {
  const r = result as CallToolText;
  if (!Array.isArray(r.content) || r.content.length !== 1) {
    throw new Error(`unexpected content shape: ${JSON.stringify(r.content)}`);
  }
  const first = r.content[0]!;
  if (first.type !== "text" || typeof first.text !== "string") {
    throw new Error(`expected single text content, got ${first.type}`);
  }
  return first.text;
}

async function connectedClient(collectionId: string, embeddingModelId: string) {
  const server = createMcpServer({
    collectionId,
    embeddingModelId,
    searchDeps: {
      // Same deterministic embedder ⇒ query vector == ingest vector for identical text.
      embedQuery: async (_collectionId, q) =>
        deterministicEmbedder(DIM).doEmbed({ values: [q] }).then((r) => {
          const first = r.embeddings[0];
          if (!first) throw new Error("no embedding");
          return first;
        }),
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return { client, server };
}

describe("sub-task 4: MCP server + search_knowledge", () => {
  it("tools/list exposes exactly search_knowledge matching the golden schema", async () => {
    const { collectionId, embeddingModelId } = await bootstrapWithIngestedContent(
      "mcp-tools-list",
      "<p>Stadshuset har öppet måndag till fredag.</p>",
    );
    const { client } = await connectedClient(collectionId, embeddingModelId);

    const tools = await client.listTools();
    expect(tools.tools.length).toBe(1);
    const tool = tools.tools[0]!;
    expect(tool.name).toBe("search_knowledge");

    // Pin the wire-format descriptor (name, description, inputSchema, etc.).
    // Vitest's toMatchFileSnapshot writes the file on first run, then asserts
    // equality on subsequent runs. Any drift in the tool surface fails CI.
    await expect(JSON.stringify(tool, null, 2)).toMatchFileSnapshot(
      "./golden/search_knowledge.json",
    );
  });

  it("tools/call returns JSON-in-text under 3.5 KB with hits from the crawled domain", async () => {
    const text = "Stadshuset har öppet måndag till fredag 08-17. Stängt på helger.";
    const { collectionId, embeddingModelId, sourceDomain } = await bootstrapWithIngestedContent(
      "mcp-call",
      `<p>${text}</p>`,
    );
    const { client } = await connectedClient(collectionId, embeddingModelId);

    const result = await client.callTool({
      name: "search_knowledge",
      arguments: { query: text, top_k: 5 },
    });

    const text2 = textPayload(result);
    expect(Buffer.byteLength(text2, "utf8")).toBeLessThanOrEqual(3584);
    const payload = JSON.parse(text2) as {
      results: { text: string; source_url: string; title: string | null; score: number }[];
    };
    expect(payload.results.length).toBeGreaterThanOrEqual(1);
    expect(payload.results[0]!.source_url).toContain(sourceDomain);
    expect(payload.results[0]!.score).toBeGreaterThan(0); // deterministic embedder + identical text → high score
  });

  it("collection-scope: a query through Collection A never returns chunks from Collection B's sources", async () => {
    // Collection A
    const a = await bootstrapWithIngestedContent("scope-a", "<p>Alpha alpha alpha.</p>");
    // Need to clear fixtureServer reference so the next bootstrap stands up a fresh one.
    await fixtureServer.close();

    // Collection B with the SAME embedding model would let us prove the
    // `collection_source` filter independently of the model-id filter.
    const bCred = await createProviderCredential({
      kind: "openai",
      label: "B-cred",
      apiKey: "sk-test-B-XXXX",
    });
    const bModel = await createEmbeddingModel({
      name: "B-model",
      providerCredentialId: bCred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    const bColl = await createCollection({
      slug: "scope-b",
      name: "Scope B",
      embeddingModelId: bModel.id,
    });
    fixtureServer = await startFixtureServer([
      { path: "/page", title: "B page", bodyHtml: "<p>Beta beta beta.</p>" },
    ]);
    const bSource = await createCrawlSourceForCollection(bColl.slug, {
      url: `${fixtureServer.url}/page`,
      crawlType: "crawl",
      depth: 0,
      updateIntervalMinutes: null,
    });
    const bRun = await enqueueRun(bSource.id);
    await processCrawlRun(bRun.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider-B"),
    });

    const { client } = await connectedClient(a.collectionId, a.embeddingModelId);
    const result = await client.callTool({
      name: "search_knowledge",
      arguments: { query: "beta beta beta", top_k: 25 },
    });
    const payload = JSON.parse(textPayload(result)) as {
      results: { text: string; source_url: string }[];
    };
    // None of the returned results should contain Collection B's text.
    for (const hit of payload.results) {
      expect(hit.text.toLowerCase()).not.toContain("beta");
    }
  });
});
