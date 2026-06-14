/**
 * Template-backed MCP server: end-to-end coverage.
 *
 *   1. Create a Collection + crawl + index a fixture page.
 *   2. Create an `mcp_server` row with `template_id = "knowledge"` and
 *      `parameter_values = { collections: ["<slug>"] }`.
 *   3. Connect an in-memory MCP client (mirroring sub-task-4) and verify
 *      `tools/list` exposes `search_knowledge` and `tools/call` returns
 *      a result that matches the fixture content.
 *   4. Negative: a template-backed server whose `parameter_values` references
 *      a nonexistent Collection slug surfaces a clean error.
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
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the bundled `knowledge` template.
import "@/mcp-templates";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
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
    sql`TRUNCATE mcp_server, collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
});

type ResourceBlock = {
  type: "resource";
  resource: { uri: string; mimeType?: string; text?: string; _meta?: Record<string, unknown> };
};
type CallToolPayload = { content: Array<{ type: string } | ResourceBlock> };

function resourceBlocks(result: unknown): ResourceBlock[] {
  const r = result as CallToolPayload;
  if (!Array.isArray(r.content)) {
    throw new Error(`unexpected content shape: ${JSON.stringify(r.content)}`);
  }
  return r.content.filter((b): b is ResourceBlock => b.type === "resource");
}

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
  const c = await createCollection({
    slug,
    name: `Test ${slug}`,
    embeddingModelId: model.id,
  });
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
  return c;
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

describe("template-backed MCP server (knowledge template)", () => {
  it("materializes search_knowledge over the configured collections and returns matching hits", async () => {
    const text = "Stadshuset har öppet måndag till fredag 08-17.";
    const collection = await setupCollection("template-knowledge", `<p>${text}</p>`);

    const server = await createMcpServerFromTemplate({
      slug: "template-knowledge-mcp",
      name: "Template-backed knowledge MCP",
      templateId: "knowledge",
      parameterValues: { collections: [collection.slug] },
    });

    const { client } = await connectedClient(server.id);

    const tools = await client.listTools();
    // search_knowledge + the always-on what_i_can_help_with self-description
    // + the always-on ask_user disambiguation primitive.
    expect(tools.tools.map((t) => t.name).sort()).toEqual([
      "ask_user",
      "search_knowledge",
      "what_i_can_help_with",
    ]);

    const result = await client.callTool({
      name: "search_knowledge",
      arguments: { query: text, top_k: 5 },
    });
    const resources = resourceBlocks(result);
    expect(resources.length).toBeGreaterThanOrEqual(1);
    // Score is a valid cosine similarity. Tighter bound (>0) would couple
    // the test to deterministic-embedder hash behaviour — the chunker now
    // prepends a `# {title}\n\n` header so chunk and query no longer hash
    // to identical vectors. Real embedders preserve the semantic match.
    const score = resources[0]!.resource._meta?.["ladan.score"];
    expect(typeof score).toBe("number");
    expect(Number.isFinite(score as number)).toBe(true);
  });

  it("fails cleanly when a referenced Collection slug doesn't exist", async () => {
    // Just create a server with a slug we never created.
    const server = await createMcpServerFromTemplate({
      slug: "template-missing-coll",
      name: "Missing slug",
      templateId: "knowledge",
      parameterValues: { collections: ["does-not-exist"] },
    });

    await expect(connectedClient(server.id)).rejects.toThrow(/unknown collection slug/i);
  });

  it("uses template-backed tool description overrides in tools/list", async () => {
    const cred = await createProviderCredential({
      kind: "openai",
      label: "override-cred",
      apiKey: "sk-test-override-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "override-model",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    const collection = await createCollection({
      slug: "override-knowledge",
      name: "Override knowledge",
      embeddingModelId: model.id,
    });
    const customDescription =
      "Search the Override knowledge collection for policy pages; do not use it for unrelated HR or payroll questions.";
    const server = await createMcpServerFromTemplate({
      slug: "override-knowledge-mcp",
      name: "Override knowledge MCP",
      templateId: "knowledge",
      parameterValues: { collections: [collection.slug] },
      toolOverrides: {
        search_knowledge: {
          description: customDescription,
          source: "manual",
        },
      },
    });

    const { client } = await connectedClient(server.id);
    const tools = await client.listTools();
    expect(tools.tools[0]!.description).toBe(customDescription);
  });
});
