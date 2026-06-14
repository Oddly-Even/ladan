/**
 * `overview` tool kind — corpus-level synthesis. End-to-end + graph-level.
 *
 *   1. Graph: `runOverview` retrieves broadly, maps each source to a summary,
 *      and reduces to a cited answer — with sources judged "NOT RELEVANT" by
 *      the map step dropped from the citations.
 *   2. Template wiring: the `knowledge` template with `enable_overview` exposes
 *      BOTH search_knowledge and overview; overview returns a `text` answer plus
 *      `structuredContent` (answer + citations + source_count).
 *   3. Progress: a client passing a progressToken receives notifications while
 *      the graph runs.
 *
 * The chat model is the deterministic test fake (no real provider call); the
 * embedder is the deterministic test embedder.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { runOverview } from "@/lib/llm/graphs/overview";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the bundled `knowledge` template.
import "@/mcp-templates";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { deterministicChatModel } from "../helpers/deterministic-chat";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";
import { reconcileCollection } from "../helpers/reconcile";

const DIM = 1536;
let fixtureServer: FixtureServer;

afterAll(async () => {
  if (fixtureServer) await fixtureServer.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, completion_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, usage_event RESTART IDENTITY CASCADE`,
  );
});

const deterministicQueryEmbed = async (_collectionId: string, q: string) => {
  const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
  const first = out.embeddings[0];
  if (!first) throw new Error("no embedding");
  return first;
};

async function setupCollection(slug: string, bodyHtml: string) {
  fixtureServer = await startFixtureServer([
    { path: "/page", title: `Page for ${slug}`, bodyHtml },
  ]);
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
  const { source } = await createCrawlSourceForCollection(c.slug, {
    url: `${fixtureServer.url}/page`,
    crawlType: "crawl",
    depth: 0,
  });
  const run = await enqueueRun(source.id);
  await processCrawlRun(run.id, {
    embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
  });
  await reconcileCollection(c.id);
  const completionModel = await createCompletionModel({
    name: `${slug}-synth`,
    providerCredentialId: cred.id,
    modelName: "gpt-4o-mini",
  });
  return { collection: c, completionModelId: completionModel.id };
}

describe("overview tool kind", () => {
  it("runOverview retrieves, maps per source, and reduces to a cited answer", async () => {
    const { collection, completionModelId } = await setupCollection(
      "overview-basic",
      "<p>Kommunen erbjuder snöröjning och halkbekämpning på prioriterade vägar under vintern.</p>",
    );

    const result = await runOverview(
      {
        query: "snöröjning vinterväghållning",
        collectionIds: [collection.id],
        completionModelId,
        topK: 5,
        attribution: { mcpServerId: null, toolName: "overview" },
      },
      {
        searchDeps: { embedQuery: deterministicQueryEmbed },
        buildChatModel: () => deterministicChatModel(),
      },
    );

    // The reduce step produced prose; the single crawled page is one citation.
    expect(result.answer).toContain("SYNTH:");
    expect(result.sourceCount).toBe(1);
    expect(result.citations).toHaveLength(1);
    expect(result.citations[0]?.n).toBe(1);
    expect(result.citations[0]?.source_url).toBeTruthy();
  });

  it("drops sources the map step judges NOT RELEVANT and falls back when none remain", async () => {
    const { collection, completionModelId } = await setupCollection(
      "overview-irrelevant",
      "<p>Helt orelaterat innehåll om något annat ämne.</p>",
    );

    const result = await runOverview(
      {
        query: "snöröjning",
        collectionIds: [collection.id],
        completionModelId,
        topK: 5,
        attribution: { mcpServerId: null, toolName: "overview" },
      },
      {
        searchDeps: { embedQuery: deterministicQueryEmbed },
        // Force the map step to mark every source irrelevant.
        buildChatModel: () => deterministicChatModel({ build: () => "NOT RELEVANT" }),
      },
    );

    expect(result.citations).toHaveLength(0);
    expect(result.sourceCount).toBe(0);
    expect(result.answer).toMatch(/could not find/i);
  });

  it("knowledge template exposes overview; tools/list pins the golden, tools/call returns prose + structuredContent", async () => {
    const { collection, completionModelId } = await setupCollection(
      "overview-wire",
      "<p>Stadshuset har öppet måndag till fredag 08-17.</p>",
    );
    const server = await createMcpServerFromTemplate({
      slug: "overview-wire-mcp",
      name: "Overview wire",
      templateId: "knowledge",
      parameterValues: {
        collections: [collection.slug],
        enable_overview: true,
        overview_model_id: completionModelId,
      },
    });

    const instance = await createMcpServerInstance({
      mcpServerId: server.id,
      ctx: {
        mcpServerId: server.id,
        mcpServerSlug: "overview-wire-mcp",
        publicBaseUrl: "http://localhost:3001",
        caller: null,
      },
      toolDeps: {
        searchDeps: { embedQuery: deterministicQueryEmbed },
        overviewGraphDeps: { buildChatModel: () => deterministicChatModel() },
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await instance.connect(serverTransport);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(clientTransport);

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "ask_user",
      "overview",
      "search_knowledge",
      "what_i_can_help_with",
    ]);
    const overview = tools.find((t) => t.name === "overview")!;
    // Title localizes from MCP_DEFAULT_LOCALE (default "sv").
    expect(overview.title).toBe("Ämnesöversikt");
    await expect(JSON.stringify(overview, null, 2)).toMatchFileSnapshot("./golden/overview.json");

    const result = (await client.callTool({
      name: "overview",
      arguments: { query: "stadshuset öppettider", top_k: 5 },
    })) as {
      content: { type: string; text?: string }[];
      structuredContent?: { answer: string; citations: unknown[]; source_count: number };
    };
    const text = result.content.find((b) => b.type === "text")?.text;
    expect(text).toContain("SYNTH:");
    expect(result.structuredContent?.source_count).toBe(1);
    expect(result.structuredContent?.citations).toHaveLength(1);

    await client.close();
  });

  it("emits progress notifications while the graph runs", async () => {
    const { collection, completionModelId } = await setupCollection(
      "overview-progress",
      "<p>Återvinning och sophämtning sköts av kommunen.</p>",
    );
    const server = await createMcpServerFromTemplate({
      slug: "overview-progress-mcp",
      name: "Overview progress",
      templateId: "knowledge",
      parameterValues: {
        collections: [collection.slug],
        enable_overview: true,
        overview_model_id: completionModelId,
      },
    });
    const instance = await createMcpServerInstance({
      mcpServerId: server.id,
      ctx: {
        mcpServerId: server.id,
        mcpServerSlug: "overview-progress-mcp",
        publicBaseUrl: "http://localhost:3001",
        caller: null,
      },
      toolDeps: {
        searchDeps: { embedQuery: deterministicQueryEmbed },
        overviewGraphDeps: { buildChatModel: () => deterministicChatModel() },
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await instance.connect(serverTransport);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(clientTransport);

    const messages: string[] = [];
    await client.callTool(
      { name: "overview", arguments: { query: "återvinning sophämtning" } },
      undefined,
      { onprogress: (p) => messages.push(p.message ?? "") },
    );
    expect(messages.length).toBeGreaterThanOrEqual(1);

    await client.close();
  });
});
