/**
 * Operator tool-playground: legacy + template-backed dispatch.
 *
 * Exercises `runToolOnServer` directly (the service-layer twin of the
 * session-gated server action). Auth is tested elsewhere; this suite only
 * covers the (slug, toolName) → runTool dispatch + the LLM-view formatter
 * staying in sync with the MCP wire path.
 *
 * Done-when criteria:
 *   1. Legacy server with a search_knowledge tool returns hits + a valid
 *      LLM-view (parses, byte-cap honored, same shape MCP would return).
 *   2. Template-backed server resolves slugs → ids via materialize and
 *      returns the same shape against the same content.
 *   3. Empty Collection → 0 hits, empty results array, no error.
 *   4. Unknown tool name → thrown error with "not found".
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import {
  addToolToMcpServer,
  createMcpServer,
  createMcpServerFromTemplate,
} from "@/lib/mcp/mcp-servers";
import {
  SEARCH_KNOWLEDGE_KIND,
  SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES_DEFAULT,
} from "@/lib/mcp/tools/search-knowledge";
import { runToolOnServer } from "@/lib/mcp/tools/run-tool-on-server";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the `knowledge` template.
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

/**
 * Deterministic embedder shared between ingest + query so semantically
 * identical input strings produce identical vectors — score is then a
 * meaningful similarity signal (not just noise).
 */
const testDeps = {
  embedQuery: async (_collectionId: string, q: string): Promise<number[]> => {
    const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
    const first = out.embeddings[0];
    if (!first) throw new Error("no embedding");
    return first;
  },
};

async function setupCollection(
  slug: string,
  bodyHtml: string,
): Promise<{ id: string; slug: string; sourceDomain: string }> {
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
  return { id: c.id, slug: c.slug, sourceDomain: new URL(fixtureServer.url).host };
}

async function setupEmptyCollection(slug: string): Promise<{ id: string; slug: string }> {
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
    name: `Empty ${slug}`,
    embeddingModelId: model.id,
  });
  return { id: c.id, slug: c.slug };
}

describe("tool playground: runToolOnServer", () => {
  it("legacy server: dispatches by tool name, returns hits + valid LLM view", async () => {
    const text = "Stadshuset har öppet måndag till fredag 08-17.";
    const c = await setupCollection("playground-legacy", `<p>${text}</p>`);

    const server = await createMcpServer({
      slug: "playground-legacy-server",
      name: "Playground legacy",
    });
    await addToolToMcpServer({
      mcpServerId: server.id,
      toolKind: SEARCH_KNOWLEDGE_KIND,
      toolName: "search_knowledge",
      config: { collectionIds: [c.id] },
    });

    const result = await runToolOnServer(
      server.slug,
      "search_knowledge",
      { query: text, top_k: 5 },
      testDeps,
    );

    expect(result.kind).toBe(SEARCH_KNOWLEDGE_KIND);
    expect(result.hits.length).toBeGreaterThanOrEqual(1);
    expect(result.hits[0]!.source_url).toContain(c.sourceDomain);
    expect(Number.isFinite(result.hits[0]!.score)).toBe(true);

    // LLM view: spec-conformant CallToolResult (resource blocks, attribution in each).
    expect(Buffer.byteLength(result.llmView, "utf8")).toBeLessThanOrEqual(
      SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES_DEFAULT,
    );
    const parsed = JSON.parse(result.llmView) as {
      content: Array<{ type: string }>;
    };
    const resources = parsed.content.filter((b) => b.type === "resource");
    expect(resources.length).toBe(result.hits.length);
  });

  it("template-backed server: resolves slugs via materialize and returns equivalent shape", async () => {
    const text = "Biblioteket har öppet alla dagar i veckan.";
    const c = await setupCollection("playground-template", `<p>${text}</p>`);

    const server = await createMcpServerFromTemplate({
      slug: "playground-template-server",
      name: "Playground template",
      templateId: "knowledge",
      parameterValues: { collections: [c.slug] },
    });

    const result = await runToolOnServer(
      server.slug,
      "search_knowledge",
      { query: text, top_k: 5 },
      testDeps,
    );

    expect(result.kind).toBe(SEARCH_KNOWLEDGE_KIND);
    expect(result.hits.length).toBeGreaterThanOrEqual(1);
    expect(Number.isFinite(result.hits[0]!.score)).toBe(true);
    const parsed = JSON.parse(result.llmView) as { content: Array<{ type: string }> };
    const resources = parsed.content.filter((b) => b.type === "resource");
    expect(resources.length).toBe(result.hits.length);
  });

  it("empty collection: returns 0 hits + zero resource blocks (no throw)", async () => {
    const c = await setupEmptyCollection("playground-empty");

    const server = await createMcpServer({
      slug: "playground-empty-server",
      name: "Playground empty",
    });
    await addToolToMcpServer({
      mcpServerId: server.id,
      toolKind: SEARCH_KNOWLEDGE_KIND,
      toolName: "search_knowledge",
      config: { collectionIds: [c.id] },
    });

    const result = await runToolOnServer(
      server.slug,
      "search_knowledge",
      { query: "anything", top_k: 5 },
      testDeps,
    );

    expect(result.hits.length).toBe(0);
    const parsed = JSON.parse(result.llmView) as { content: Array<{ type: string }> };
    expect(parsed.content.filter((b) => b.type === "resource")).toEqual([]);
    // Empty path still carries a leading text block ("Inga träffar för ...").
    expect(parsed.content.some((b) => b.type === "text")).toBe(true);
  });

  it("unknown tool name on a server throws a clean error", async () => {
    const c = await setupEmptyCollection("playground-missing-tool");

    const server = await createMcpServer({
      slug: "playground-missing-tool-server",
      name: "Playground missing-tool",
    });
    await addToolToMcpServer({
      mcpServerId: server.id,
      toolKind: SEARCH_KNOWLEDGE_KIND,
      toolName: "search_knowledge",
      config: { collectionIds: [c.id] },
    });

    await expect(
      runToolOnServer(server.slug, "search_other_thing", { query: "x" }, testDeps),
    ).rejects.toThrow(/not found/i);
  });

  it("unknown server slug throws a clean error", async () => {
    await expect(
      runToolOnServer("no-such-server", "search_knowledge", { query: "x" }, testDeps),
    ).rejects.toThrow(/not found/i);
  });
});
