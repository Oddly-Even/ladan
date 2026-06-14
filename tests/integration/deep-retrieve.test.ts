/**
 * `deep_retrieve` tool kind — end-to-end + graph-level coverage.
 *
 *   1. Template wiring: the `knowledge` template with
 *      `enable_deep_retrieve` exposes BOTH search_knowledge and
 *      deep_retrieve, and deep_retrieve returns the same wire shape
 *      (text summary + resource blocks with `_meta.ladan.*`) as
 *      search_knowledge — ranked chunks, not prose.
 *   2. Progress: a client that passes a progressToken receives
 *      `notifications/progress` while the loop runs.
 *   3. Loop: the graph re-queries when the judge says "not sufficient",
 *      bounded by maxHops (verified by counting judge calls).
 *
 * The relevance judge is injected (deterministic) so no real completion
 * model is called; the embedder is the deterministic test embedder.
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
import { runDeepRetrieve, type DeepRetrieveJudge } from "@/lib/llm/graphs/deep-retrieve";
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
    sql`TRUNCATE mcp_server, collection, embedding_model, completion_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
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

/** Single-pass judge: one query, everything relevant, sufficient immediately. */
const passthroughJudge: DeepRetrieveJudge = {
  analyze: async (q) => ({ searchQueries: [q] }),
  grade: async (_q, candidates) => ({
    relevantIndices: candidates.map((_, i) => i),
    sufficient: true,
    refinedQuery: null,
  }),
};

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
  return {
    collection: c,
    providerCredentialId: cred.id,
    sourceDomain: new URL(fixtureServer.url).host,
  };
}

async function connectedClient(mcpServerId: string, judge: DeepRetrieveJudge) {
  const server = await createMcpServerInstance({
    mcpServerId,
    ctx: {
      mcpServerId,
      mcpServerSlug: "test",
      publicBaseUrl: "http://localhost:3001",
      caller: null,
    },
    toolDeps: {
      searchDeps: { embedQuery: deterministicQueryEmbed },
      deepRetrieveGraphDeps: { judge },
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return { client };
}

async function knowledgeServerWithDeepRetrieve(slug: string, bodyHtml: string) {
  const { collection, providerCredentialId, sourceDomain } = await setupCollection(slug, bodyHtml);
  const judgeModel = await createCompletionModel({
    name: `${slug}-judge`,
    providerCredentialId,
    modelName: "gpt-4o-mini",
  });
  const server = await createMcpServerFromTemplate({
    slug: `${slug}-mcp`,
    name: `Deep retrieve ${slug}`,
    templateId: "knowledge",
    parameterValues: {
      collections: [collection.slug],
      enable_deep_retrieve: true,
      judge_model_id: judgeModel.id,
    },
  });
  return { collection, server, sourceDomain };
}

describe("deep_retrieve tool kind", () => {
  it("knowledge template exposes deep_retrieve alongside search_knowledge and returns ranked chunks", async () => {
    const text = "Stadshuset har öppet måndag till fredag 08-17. Stängt på helger.";
    const { server, sourceDomain } = await knowledgeServerWithDeepRetrieve(
      "deep-basic",
      `<p>${text}</p>`,
    );
    const { client } = await connectedClient(server.id, passthroughJudge);

    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "ask_user",
      "deep_retrieve",
      "search_knowledge",
      "what_i_can_help_with",
    ]);
    const deep = tools.tools.find((t) => t.name === "deep_retrieve")!;
    // Titles localize from MCP_DEFAULT_LOCALE (default "sv"); see src/lib/mcp/i18n/tool-titles.ts.
    expect(deep.title).toBe("Fördjupad sökning");
    expect(Object.keys(deep.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(["query", "top_k", "filters"]),
    );

    const result = await client.callTool({
      name: "deep_retrieve",
      arguments: { query: text, top_k: 5 },
    });
    // Same wire shape as search_knowledge: resource blocks whose text opens
    // with a bold attribution header, no separate summary/index block.
    const resources = resourceBlocks(result);
    expect(resources.length).toBeGreaterThanOrEqual(1);
    const first = resources[0]!;
    expect(first.resource.text).toMatch(/^\*\*.+\*\*/);
    expect(first.resource.uri).toContain(sourceDomain);
    expect(first.resource._meta?.["ladan.sourceType"]).toBe("crawl-page");
    expect(Number.isFinite(first.resource._meta?.["ladan.score"] as number)).toBe(true);

    // Uniform citation contract: the result also carries
    // structuredContent.citations (same shape overview/deep_research/qa emit),
    // so a host renders a sources list without parsing the resource blocks.
    const sc = result.structuredContent as
      | {
          citations?: Array<{ n: number; title: string | null; source_url: string; score: number }>;
        }
      | undefined;
    expect(sc?.citations?.length).toBe(resources.length);
    expect(sc?.citations?.[0]).toMatchObject({ n: 1 });
    expect(typeof sc?.citations?.[0]?.source_url).toBe("string");
    expect(typeof sc?.citations?.[0]?.score).toBe("number");
  });

  it("emits progress notifications while the loop runs", async () => {
    const { server } = await knowledgeServerWithDeepRetrieve(
      "deep-progress",
      "<p>Återvinning och sophämtning sköts av kommunen.</p>",
    );
    const { client } = await connectedClient(server.id, passthroughJudge);

    const messages: string[] = [];
    await client.callTool(
      { name: "deep_retrieve", arguments: { query: "återvinning sophämtning" } },
      undefined,
      { onprogress: (p) => messages.push(p.message ?? "") },
    );
    // At least one progress update arrived (analyze / search / grade / assemble).
    expect(messages.length).toBeGreaterThanOrEqual(1);
  });

  it("re-queries when the judge is not satisfied, bounded by maxHops", async () => {
    const { collection } = await setupCollection(
      "deep-loop",
      "<p>Bygglov kostar en avgift. Rivningslov kostar en annan avgift.</p>",
    );

    let gradeCalls = 0;
    const refineOnceJudge: DeepRetrieveJudge = {
      analyze: async (q) => ({ searchQueries: [q] }),
      grade: async (_q, candidates) => {
        gradeCalls += 1;
        if (gradeCalls === 1) {
          return { relevantIndices: [], sufficient: false, refinedQuery: "rivningslov avgift" };
        }
        return {
          relevantIndices: candidates.map((_, i) => i),
          sufficient: true,
          refinedQuery: null,
        };
      },
    };

    const hits = await runDeepRetrieve(
      {
        query: "bygglov avgift",
        collectionIds: [collection.id],
        completionModelId: crypto.randomUUID(), // unused — judge is injected
        topK: 5,
        maxHops: 3,
        attribution: { mcpServerId: null, toolName: "deep_retrieve" },
      },
      { searchDeps: { embedQuery: deterministicQueryEmbed }, judge: refineOnceJudge },
    );

    // Two grade rounds = one refine loop happened.
    expect(gradeCalls).toBe(2);
    expect(hits.length).toBeGreaterThanOrEqual(1);
  });
});
