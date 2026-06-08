/**
 * Feeds template end-to-end:
 *
 *   1. Create a Collection + a `crawlType="feed"` source.
 *   2. Drive `processCrawlRun` with injected feed entries + a deterministic
 *      embedder, then reconcile so the `feed_entry` Tier-2 table exists.
 *   3. Register an MCP server from the `feeds` template.
 *   4. Connect an in-memory MCP client and call `search_feeds` in recency mode
 *      (no query → newest first) and semantic mode (with a query).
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
import { enqueueRunOrThrow } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { createTemplateBackedMcpSetup } from "@/lib/mcp/template-setup";
import { authzFromActor } from "@/lib/auth/authz-context";
import { FEED_PROVIDER } from "@/lib/crawler/feed/types";
import type { CrawlPage } from "@/lib/crawler/crawl-runner";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { reconcileCollection } from "../helpers/reconcile";

const DIM = 1536;
const adminAuthz = authzFromActor({ kind: "operator", userId: "u1", role: "admin" });

type CallToolText = { content: Array<{ type: string; text?: string }> };
function textPayload(result: unknown): string {
  const first = (result as CallToolText).content[0]!;
  if (first.type !== "text" || typeof first.text !== "string") {
    throw new Error("expected text content");
  }
  return first.text;
}

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
});

function feedEntry(id: string, published: string, title: string, body: string): CrawlPage {
  return {
    url: id,
    title,
    rawText: body,
    etag: null,
    lastModified: null,
    fileLinks: [],
    metadata: {
      provider: FEED_PROVIDER,
      link: `https://example.se/${id}`,
      published,
      updated: null,
      author: "Riksdagen",
      categories: ["sfs"],
      feedTitle: "Riksdagen – SFS",
      feedUrl: "https://example.se/rss",
    },
  };
}

async function connectedClient(mcpServerId: string) {
  const server = await createMcpServerInstance({
    mcpServerId,
    ctx: {
      mcpServerId,
      mcpServerSlug: "test",
      publicBaseUrl: "http://localhost:3001",
      caller: null,
    },
    toolDeps: {
      searchDeps: {
        embedQuery: async (_collectionId: string, q: string) => {
          const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
          const first = out.embeddings[0];
          if (!first) throw new Error("no embedding");
          return first;
        },
      },
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return { client };
}

describe("template-backed MCP server (feeds template)", () => {
  it("exposes search_feeds with recency + semantic modes", async () => {
    const cred = await createProviderCredential({
      kind: "openai",
      label: "feeds-cred",
      apiKey: "sk-test-feeds-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "feeds-model",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    const col = await createCollection({
      slug: "riksdagen-feeds",
      name: "Riksdagen feeds",
      embeddingModelId: model.id,
    });
    const { source } = await createCrawlSourceForCollection(col.slug, {
      url: "https://example.se/rss",
      crawlType: "feed",
      depth: 0,
    });

    const entries = [
      feedEntry("e-old", "2025-01-01T00:00:00.000Z", "Old law", "text about an old law"),
      feedEntry("e-new", "2025-06-03T00:00:00.000Z", "New building permit law", "bygglov rules"),
      feedEntry("e-mid", "2025-03-01T00:00:00.000Z", "Mid law", "text about a mid law"),
    ];
    const run = await enqueueRunOrThrow(source.id);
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
    await reconcileCollection(col.id);

    const mcp = await createMcpServerFromTemplate({
      slug: "riksdagen-feeds-mcp",
      name: "Riksdagen feeds MCP",
      templateId: "feeds",
      parameterValues: { collection: col.slug },
    });

    const { client } = await connectedClient(mcp.id);

    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(["search_feeds"]);

    // Recency mode (no query): newest first, structured fields populated.
    const recent = await client.callTool({ name: "search_feeds", arguments: { top_k: 10 } });
    const recentPayload = JSON.parse(textPayload(recent)) as {
      results: Array<{
        title: string;
        link: string;
        published: string;
        source: string;
        score: number | null;
      }>;
    };
    expect(recentPayload.results.map((r) => r.link)).toEqual([
      "https://example.se/e-new",
      "https://example.se/e-mid",
      "https://example.se/e-old",
    ]);
    expect(recentPayload.results[0]).toMatchObject({
      published: "2025-06-03T00:00:00.000Z",
      source: "Riksdagen – SFS",
      score: null,
    });

    // Semantic mode (with query): runs and returns valid feed-shaped records.
    const semantic = await client.callTool({
      name: "search_feeds",
      arguments: { query: "bygglov rules", top_k: 5 },
    });
    const semanticPayload = JSON.parse(textPayload(semantic)) as {
      results: Array<{ link: string; score: number | null }>;
    };
    expect(semanticPayload.results.length).toBeGreaterThan(0);
    expect(typeof semanticPayload.results[0]!.score).toBe("number");
  });

  it("reuses a populated feed collection without requiring a source URL", async () => {
    const cred = await createProviderCredential({
      kind: "openai",
      label: "feeds-reuse-cred",
      apiKey: "sk-test-feeds-reuse-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "feeds-reuse-model",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    const col = await createCollection({
      slug: "existing-feeds",
      name: "Existing feeds",
      embeddingModelId: model.id,
    });
    const { source } = await createCrawlSourceForCollection(col.slug, {
      url: "https://example.se/rss",
      crawlType: "feed",
      depth: 0,
    });
    const entries = [feedEntry("e1", "2025-06-01T00:00:00.000Z", "Entry one", "body one")];
    const run = await enqueueRunOrThrow(source.id);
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
    await reconcileCollection(col.id);

    // No `source` provided — reuse the already-populated collection.
    const result = await createTemplateBackedMcpSetup(adminAuthz, {
      templateId: "feeds",
      parameterValues: {},
      collection: { mode: "reuse", slug: col.slug },
      mcp: { slug: "existing-feeds-mcp", name: "Existing feeds MCP" },
    });
    expect(result.source).toBeNull();
    expect(result.runState).toBe("not-applicable");

    const { client } = await connectedClient(result.mcpServer.id);
    const recent = await client.callTool({ name: "search_feeds", arguments: { top_k: 10 } });
    const payload = JSON.parse(textPayload(recent)) as { results: Array<{ link: string }> };
    expect(payload.results.map((r) => r.link)).toEqual(["https://example.se/e1"]);
  });
});
