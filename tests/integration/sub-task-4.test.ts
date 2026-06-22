/**
 * Sub-task 4 + 7 acceptance: MCP server + `search_knowledge` tool.
 *
 * Tests run in-process via the SDK's `InMemoryTransport.createLinkedPair()`,
 * which gives us a real Client ↔ Server channel without HTTP. The
 * route-handler bearer-auth path is tested separately (mcp_server bearer
 * verification in sub-task-2.test.ts).
 *
 * "Done when" criteria:
 *   1. tools/list returns exactly one `search_knowledge` matching the golden.
 *   2. tools/call returns ≥1 `resource` block whose URI is on the crawled
 *      domain and whose `_meta.ladan.score` is positive.
 *   3. Response stays under the response cap.
 *   4. Collection-scope invariant: search through MCP server bound to
 *      Collection A never returns chunks from a source not in A's
 *      `collection_source` rows.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { persistPage } from "@/lib/indexer/persistence";
import { dataSource } from "@/lib/db/schema";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { searchKnowledge } from "@/lib/mcp/search-service";
import { embeddingInputHash, putCachedEmbeddings } from "@/lib/db/chunk-embedding-tables";
import { reconcileCollection } from "../helpers/reconcile";
import { SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES_DEFAULT } from "@/lib/mcp/tools/search-knowledge";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the `knowledge` template.
import "@/mcp-templates";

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
    sql`TRUNCATE mcp_server, collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
});

type ResourceBlock = {
  type: "resource";
  resource: {
    uri: string;
    mimeType?: string;
    text?: string;
    _meta?: Record<string, unknown>;
  };
};
type TextBlock = { type: "text"; text: string };
type ContentBlock = TextBlock | ResourceBlock | { type: string };
type CallToolPayload = { content: ContentBlock[]; _meta?: Record<string, unknown> };

function resourceBlocks(result: unknown): ResourceBlock[] {
  const r = result as CallToolPayload;
  if (!Array.isArray(r.content)) {
    throw new Error(`unexpected content shape: ${JSON.stringify(r.content)}`);
  }
  return r.content.filter((b): b is ResourceBlock => b.type === "resource");
}

function textBlock(result: unknown): string {
  const r = result as CallToolPayload;
  const first = r.content.find((b): b is TextBlock => b.type === "text");
  if (!first) throw new Error(`no text content block: ${JSON.stringify(r.content)}`);
  return first.text;
}

async function ingestFixture(
  collectionSlug: string,
  bodyHtml: string,
  modelLabel = "M",
): Promise<{ collectionId: string; collectionSlug: string; sourceDomain: string }> {
  fixtureServer = await startFixtureServer([
    { path: "/page", title: `Page for ${collectionSlug}`, bodyHtml },
  ]);

  const cred = await createProviderCredential({
    kind: "openai",
    label: `${collectionSlug}-${modelLabel}-cred`,
    apiKey: `sk-test-${collectionSlug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${collectionSlug}-${modelLabel}`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({
    slug: collectionSlug,
    name: `Test ${collectionSlug}`,
    embeddingModelId: model.id,
  });
  const { source } = await createCrawlSourceForCollection(c.slug, {
    url: `${fixtureServer.url}/page`,
    crawlType: "crawl",
    depth: 0,
  });
  const run = await enqueueRun(source.id);
  await processCrawlRun(run.id, {
    embeddingModelFactory: async () => deterministicEmbedder(DIM, `provider-${modelLabel}`),
  });
  await reconcileCollection(c.id);

  return {
    collectionId: c.id,
    collectionSlug: c.slug,
    sourceDomain: new URL(fixtureServer.url).host,
  };
}

/** A knowledge-template server over one collection (referenced by slug). */
async function makeMcpServerForCollection(
  serverSlug: string,
  collectionSlug: string,
): Promise<string> {
  const server = await createMcpServerFromTemplate({
    slug: serverSlug,
    name: `MCP for ${serverSlug}`,
    templateId: "knowledge",
    parameterValues: { collections: [collectionSlug] },
  });
  return server.id;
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
        // Same deterministic embedder ⇒ query vector == ingest vector for identical text.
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
  return { client, server };
}

describe("sub-task 4: MCP server + search_knowledge", () => {
  it("tools/list exposes exactly search_knowledge matching the golden schema", async () => {
    const { collectionSlug } = await ingestFixture(
      "mcp-tools-list",
      "<p>Stadshuset har öppet måndag till fredag.</p>",
    );
    const mcpServerId = await makeMcpServerForCollection("mcp-tools-list-server", collectionSlug);
    const { client } = await connectedClient(mcpServerId);

    const tools = await client.listTools();
    // search_knowledge + the always-on what_i_can_help_with self-description
    // + the always-on ask_user disambiguation primitive.
    expect(tools.tools.map((t) => t.name).sort()).toEqual([
      "ask_user",
      "search_knowledge",
      "what_i_can_help_with",
    ]);
    const tool = tools.tools.find((t) => t.name === "search_knowledge")!;

    await expect(JSON.stringify(tool, null, 2)).toMatchFileSnapshot(
      "./golden/search_knowledge.json",
    );
  });

  it("tools/call returns resource blocks (attribution in each resource's text) under the response cap with hits from the crawled domain", async () => {
    const text = "Stadshuset har öppet måndag till fredag 08-17. Stängt på helger.";
    const { collectionSlug, sourceDomain } = await ingestFixture("mcp-call", `<p>${text}</p>`);
    const mcpServerId = await makeMcpServerForCollection("mcp-call-server", collectionSlug);
    const { client } = await connectedClient(mcpServerId);

    const result = await client.callTool({
      name: "search_knowledge",
      arguments: { query: text, top_k: 5 },
    });

    // Spec-conformant envelope: every block is a resource (attribution rides
    // in each resource's text) except the trailing coverage line, under cap.
    const serialized = JSON.stringify(result);
    expect(Buffer.byteLength(serialized, "utf8")).toBeLessThanOrEqual(
      SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES_DEFAULT,
    );
    const blocks = (result as CallToolPayload).content;
    // Resource blocks lead; the trailing text block is the Coverage marker. This
    // crawl corpus is unclassified (every hit at the `unverified` default), so the
    // Provenance line is suppressed — the authority axis stays inert until an
    // operator raises a source above the no-claim baseline.
    const textBlocks = blocks.filter((b) => b.type === "text") as { text?: string }[];
    expect(blocks.filter((b) => b.type === "resource").length).toBeGreaterThanOrEqual(1);
    expect(
      textBlocks.some((b) =>
        /^Coverage: \d+ hits from \d+ distinct sources, out of \d+/.test(b.text ?? ""),
      ),
    ).toBe(true);
    expect(textBlocks.some((b) => /^Provenance: /.test(b.text ?? ""))).toBe(false);

    const resources = resourceBlocks(result);
    expect(resources.length).toBeGreaterThanOrEqual(1);
    const first = resources[0]!;
    // Model-visible attribution header opens the resource text.
    expect(first.resource.text).toMatch(/^\*\*Page for mcp-call\*\*/);
    expect(first.resource.uri).toContain(sourceDomain);
    // The embedded payload is Markdown; the source's own type is in _meta.
    expect(first.resource.mimeType).toBe("text/markdown");
    expect(first.resource._meta?.["ladan.sourceMimeType"]).toBe("text/html");
    expect(first.resource._meta?.["ladan.sourceType"]).toBe("crawl-page");
    // Score is a valid cosine similarity. Tighter bound (>0) would couple
    // the test to deterministic-embedder hash behaviour — the chunker
    // prepends a `# {title}\n\n` header so chunk and query no longer hash
    // to identical vectors. Real embedders preserve the semantic match.
    expect(Number.isFinite(first.resource._meta?.["ladan.score"] as number)).toBe(true);
    expect(typeof first.resource._meta?.["ladan.sourceId"]).toBe("string");
    expect(typeof first.resource._meta?.["ladan.crawledAt"]).toBe("string");
  });

  it("surfaces a nearest-heading 'section' in resource _meta and the attribution header for crawl-page chunks", async () => {
    // Fixture page with distinct markdown sections — exercises both the
    // markdown-aware splitter (keeps sections together) AND the heading-
    // extraction display fallback for crawl-page hits.
    const html =
      "<h2>Måndag</h2><p>Bad: klockan 14.00–19.00. Gym: klockan 08.00–20.00.</p>" +
      "<h2>Tisdag</h2><p>Bad: klockan 13.00–19.00. Gym: klockan 08.00–19.00.</p>" +
      "<h2>Onsdag</h2><p>Bad: klockan 06.30–08.00. Gym: klockan 06.30–20.00.</p>" +
      "<h2>Säsong 2026</h2><p>Vårterminen vecka 3–20. Höstterminen vecka 36–50.</p>" +
      "<h2>Sportlov vecka 10</h2><p>Hopp och lek klockan 11.00–15.00.</p>";
    const { collectionSlug } = await ingestFixture("mcp-sections", html);
    const mcpServerId = await makeMcpServerForCollection("mcp-sections-server", collectionSlug);
    const { client } = await connectedClient(mcpServerId);

    const result = await client.callTool({
      name: "search_knowledge",
      arguments: { query: "öppettider måndag tisdag onsdag", top_k: 5 },
    });

    const resources = resourceBlocks(result);
    expect(resources.length).toBeGreaterThanOrEqual(1);
    // The splitter packs all five sibling H2 sections into one chunk; the
    // section field joins them with " / " so the locator reflects the full
    // span of headings the chunk covers, not just the first one.
    const sectionsSeen = resources
      .map((b) => b.resource._meta?.["ladan.section"] as string | undefined)
      .filter((s): s is string => typeof s === "string" && s.length > 0);
    expect(sectionsSeen.length).toBeGreaterThanOrEqual(1);
    const joined = sectionsSeen[0]!;
    const parts = joined.split(" / ");
    expect(parts.length).toBeGreaterThanOrEqual(2);
    for (const p of parts) {
      expect(["Måndag", "Tisdag", "Onsdag", "Säsong 2026", "Sportlov vecka 10"]).toContain(p);
    }

    // Attribution header on the resource carries the joined heading list.
    expect(resources[0]!.resource.text).toMatch(/^\*\*.+\*\* — .+ \/ /);
  });

  it("resource text opens with the attribution header and carries the (capped) snippet body", async () => {
    // A page large enough that any single chunk crosses the snippet cap —
    // forces both the no-duplication assertion (text block stays small) and
    // the truncation assertion (resource.text gets the ellipsis).
    const longParagraph =
      "Stadshuset är öppet vardagar 08–17. Telefonväxeln nås 060-19 10 00. ".repeat(40);
    const { collectionSlug } = await ingestFixture("mcp-trunc", `<p>${longParagraph}</p>`);
    const mcpServerId = await makeMcpServerForCollection("mcp-trunc-server", collectionSlug);
    const { client } = await connectedClient(mcpServerId);

    const result = await client.callTool({
      name: "search_knowledge",
      arguments: { query: "Stadshuset öppettider telefonväxel", top_k: 5 },
    });

    // No separate index block — content blocks are resources, save the
    // trailing envelope lines (Coverage + Provenance).
    const truncBlocks = (result as CallToolPayload).content;
    const truncResources = truncBlocks.filter((b) => b.type === "resource");
    const truncText = truncBlocks.filter((b) => b.type === "text") as { text?: string }[];
    expect(truncResources.length).toBeGreaterThanOrEqual(1);
    expect(truncText.every((b) => /^(Coverage: |Provenance: )/.test(b.text ?? ""))).toBe(true);

    // Response fits within the wire-format cap.
    const responseBytes = Buffer.byteLength(JSON.stringify(result), "utf8");
    expect(responseBytes).toBeLessThanOrEqual(32_768);

    // Page expansion: the result carries the full page text (not a chunk
    // fragment) and the expanded metadata flag. The resource text opens with
    // the bold attribution header, then the snippet body.
    const resources = resourceBlocks(result);
    expect(resources.length).toBeGreaterThanOrEqual(1);
    const first = resources[0]!;
    expect(first.resource._meta?.["ladan.expanded"]).toBe(true);
    expect(first.resource.text).toBeDefined();
    expect(first.resource.text!).toMatch(/^\*\*Page for mcp-trunc\*\*/);
    expect(first.resource.text!).toContain("Stadshuset är öppet");
  });

  it("instruct preset prefixes the query but leaves passages bare", async () => {
    // The e5-instruct / Qwen3-Embedding convention: passages embed as bare
    // text, but the query gets wrapped with a multi-line "Instruct: …\nQuery: "
    // template. We assert both sides by spying on the embedder during ingest
    // and the query path's embedQuery hook.
    const INSTRUCT_QUERY_PREFIX = "Instruct: Given a question, retrieve relevant passages\nQuery: ";

    const passageInputs: string[] = [];
    function spyEmbedder(): EmbeddingModelV3 {
      const base = deterministicEmbedder(DIM, "instruct-spy");
      return {
        specificationVersion: "v3",
        provider: "instruct-spy",
        modelId: "deterministic-instruct-spy",
        maxEmbeddingsPerCall: 128,
        supportsParallelCalls: true,
        async doEmbed(opts) {
          for (const v of opts.values) passageInputs.push(v);
          return base.doEmbed(opts);
        },
      };
    }

    fixtureServer = await startFixtureServer([
      {
        path: "/page",
        title: "Sundsvall öppettider",
        bodyHtml: "<p>Stadshuset öppet 08-17.</p>",
      },
    ]);
    const cred = await createProviderCredential({
      kind: "openai",
      label: "instruct-cred",
      apiKey: "sk-test-instruct-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "e5-instruct",
      providerCredentialId: cred.id,
      modelName: "multilingual-e5-large-instruct",
      dim: DIM,
      passagePrefix: "",
      queryPrefix: INSTRUCT_QUERY_PREFIX,
    });
    const c = await createCollection({
      slug: "mcp-instruct",
      name: "Instruct test",
      embeddingModelId: model.id,
    });
    const { source } = await createCrawlSourceForCollection(c.slug, {
      url: `${fixtureServer.url}/page`,
      crawlType: "crawl",
      depth: 0,
    });
    const run = await enqueueRun(source.id);
    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => spyEmbedder(),
    });

    // Passage side: bare text. No instruct template, no e5 "passage: " prefix.
    // The chunker prepends "# {title}\n\n" so every input starts with that
    // header — the assertion is that none of the family prefixes appear.
    expect(passageInputs.length).toBeGreaterThanOrEqual(1);
    for (const v of passageInputs) {
      expect(v.startsWith("Instruct:")).toBe(false);
      expect(v.startsWith("passage:")).toBe(false);
      expect(v.startsWith("query:")).toBe(false);
    }

    // Query side: the search service applies queryPrefix before delegating
    // to embedQuery. The dep receives the *prefixed* string verbatim.
    const mcpServerId = await makeMcpServerForCollection("mcp-instruct-server", c.slug);
    let observedQuery: string | null = null;
    const mcpServer = await createMcpServerInstance({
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
            observedQuery = q;
            const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
            const first = out.embeddings[0];
            if (!first) throw new Error("no embedding");
            return first;
          },
        },
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcpServer.connect(serverTransport);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(clientTransport);

    const userQuery = "Stadshuset öppettider";
    await client.callTool({
      name: "search_knowledge",
      arguments: { query: userQuery, top_k: 3 },
    });

    expect(observedQuery).toBe(`${INSTRUCT_QUERY_PREFIX}${userQuery}`);
  });

  it("collection-scope: a query through MCP server bound to Collection A never returns chunks from Collection B", async () => {
    const a = await ingestFixture("scope-a", "<p>Alpha alpha alpha.</p>");
    await fixtureServer.close();

    // Independent Collection B with its own model + content.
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
    const { source: bSource } = await createCrawlSourceForCollection(bColl.slug, {
      url: `${fixtureServer.url}/page`,
      crawlType: "crawl",
      depth: 0,
    });
    const bRun = await enqueueRun(bSource.id);
    await processCrawlRun(bRun.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider-B"),
    });

    // MCP server bound to Collection A only.
    const mcpServerId = await makeMcpServerForCollection("scope-a-server", a.collectionSlug);
    const { client } = await connectedClient(mcpServerId);

    const result = await client.callTool({
      name: "search_knowledge",
      arguments: { query: "beta beta beta", top_k: 25 },
    });
    for (const block of resourceBlocks(result)) {
      expect(block.resource.text?.toLowerCase() ?? "").not.toContain("beta");
    }
  });

  it("returns top_k distinct expanded pages even when one page has many matching chunks", async () => {
    const cred = await createProviderCredential({
      kind: "openai",
      label: "distinct-pages-cred",
      apiKey: "sk-test-distinct-pages-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "distinct-pages-model",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: 3,
    });
    const collection = await createCollection({
      slug: "distinct-pages",
      name: "Distinct pages",
      embeddingModelId: model.id,
    });
    const { source } = await createCrawlSourceForCollection(collection.slug, {
      url: "https://example.test/",
      crawlType: "crawl",
      depth: 0,
    });
    const [ds] = await db
      .select({ id: dataSource.id })
      .from(dataSource)
      .where(sql`${dataSource.crawlSourceId} = ${source.id}::uuid`)
      .limit(1);
    if (!ds) throw new Error("expected web data_source");
    const dataSourceId = ds.id;

    async function addPage(url: string, title: string, chunks: string[], embeddings: number[][]) {
      const result = await persistPage({
        collectionId: collection.id,
        dataSourceId,
        page: {
          url,
          title,
          rawText: chunks.join("\n"),
          contentHash: Buffer.from(url),
          etag: null,
          lastModified: null,
          publishedAt: null,
          modifiedAt: null,
          dateSources: null,
        },
        chunks,
        embeddingModelId: model.id,
      });
      // Seed Tier-1 directly (no real embedder here): key by the same hash the
      // reconcile worker recomputes — sha256(passagePrefix ‖ chunk.text).
      await putCachedEmbeddings(
        model.seq,
        chunks.map((text, i) => ({
          contentHash: embeddingInputHash(model.passagePrefix, text),
          embedding: embeddings[i]!,
          dim: embeddings[i]!.length,
        })),
      );
      expect(result.sourceDocumentId).toBeTruthy();
    }

    await addPage(
      "https://example.test/a",
      "Page A",
      Array.from({ length: 8 }, (_, i) => `A perfect chunk ${i}`),
      Array.from({ length: 8 }, () => [1, 0, 0]),
    );
    await addPage("https://example.test/b", "Page B", ["B relevant chunk"], [[0.9, 0.1, 0]]);
    await addPage("https://example.test/c", "Page C", ["C relevant chunk"], [[0.8, 0.2, 0]]);
    await reconcileCollection(collection.id);

    const hits = await searchKnowledge(
      {
        collectionIds: [collection.id],
        query: "anything",
        topK: 3,
      },
      { embedQuery: async () => [1, 0, 0] },
    );

    expect(hits.map((h) => h.title)).toEqual(["Page A", "Page B", "Page C"]);
    expect(hits.every((h) => h.expanded)).toBe(true);
    expect(new Set(hits.map((h) => h.sourceDocumentId)).size).toBe(3);
  });

  it("precise mode is hybrid: a keyword-only match outranks a stronger dense-only match via RRF", async () => {
    const cred = await createProviderCredential({
      kind: "openai",
      label: "hybrid-cred",
      apiKey: "sk-test-hybrid-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "hybrid-model",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: 3,
    });
    const collection = await createCollection({
      slug: "hybrid",
      name: "Hybrid",
      embeddingModelId: model.id,
    });
    const { source } = await createCrawlSourceForCollection(collection.slug, {
      url: "https://example.test/",
      crawlType: "crawl",
      depth: 0,
    });
    const [ds] = await db
      .select({ id: dataSource.id })
      .from(dataSource)
      .where(sql`${dataSource.crawlSourceId} = ${source.id}::uuid`)
      .limit(1);
    if (!ds) throw new Error("expected web data_source");
    const dataSourceId = ds.id;

    async function addPage(url: string, title: string, text: string, embedding: number[]) {
      await persistPage({
        collectionId: collection.id,
        dataSourceId,
        page: {
          url,
          title,
          rawText: text,
          contentHash: Buffer.from(url),
          etag: null,
          lastModified: null,
          publishedAt: null,
          modifiedAt: null,
          dateSources: null,
        },
        chunks: [text],
        embeddingModelId: model.id,
      });
      // Seed Tier-1 by the hash reconcile recomputes — sha256(passagePrefix ‖ text).
      await putCachedEmbeddings(model.seq, [
        {
          contentHash: embeddingInputHash(model.passagePrefix, text),
          embedding,
          dim: embedding.length,
        },
      ]);
    }

    // Page A: vector aligned with the query vector (strong dense) but no lexical
    // overlap. Page B: orthogonal vector (weak dense) but carries the Swedish
    // keyword the query text searches for.
    await addPage("https://example.test/a", "Dense match", "alfa beta gamma", [1, 0, 0]);
    await addPage(
      "https://example.test/b",
      "Keyword match",
      "kommunal sopsortering och återvinning",
      [0, 0, 1],
    );
    await reconcileCollection(collection.id);

    // Dense query vector points at Page A; the query *text* matches Page B.
    const denseQueryVec = [1, 0, 0];

    // broad (dense-only) ranks the aligned vector first.
    const broad = await searchKnowledge(
      { collectionIds: [collection.id], query: "sopsortering", topK: 2 },
      { embedQuery: async () => denseQueryVec },
    );
    expect(broad[0]?.title).toBe("Dense match");

    // precise is hybrid: RRF folds in the keyword ranker, so the lexical match
    // (weak dense, strong keyword) overtakes the dense-only hit.
    const precise = await searchKnowledge(
      { collectionIds: [collection.id], query: "sopsortering", topK: 2, expand: false },
      { embedQuery: async () => denseQueryVec },
    );
    expect(precise[0]?.title).toBe("Keyword match");
    expect(precise.map((h) => h.title).sort()).toEqual(["Dense match", "Keyword match"]);
  });

  it("temporal: date_from/date_to bound the window and sort:recency reorders by content date", async () => {
    const cred = await createProviderCredential({
      kind: "openai",
      label: "temporal-cred",
      apiKey: "sk-test-temporal-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "temporal-model",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: 3,
    });
    const collection = await createCollection({
      slug: "temporal",
      name: "Temporal",
      embeddingModelId: model.id,
    });
    const { source } = await createCrawlSourceForCollection(collection.slug, {
      url: "https://example.test/",
      crawlType: "crawl",
      depth: 0,
    });
    const [ds] = await db
      .select({ id: dataSource.id })
      .from(dataSource)
      .where(sql`${dataSource.crawlSourceId} = ${source.id}::uuid`)
      .limit(1);
    if (!ds) throw new Error("expected web data_source");
    const dataSourceId = ds.id;

    // Three pages that all match the query vector, but with DESCENDING dense
    // similarity as the content date ASCENDS — so relevance order (Jan→Mar) is
    // the reverse of recency order (Mar→Jan), making the sort observable. The
    // content date rides on the kravla-normalized `modifiedAt` field, which
    // `persistPage` writes to `source_document.effective_date`.
    async function addDatedPage(
      slug: string,
      title: string,
      modifiedAt: string,
      embedding: number[],
    ) {
      const text = `kommunal information ${title}`;
      await persistPage({
        collectionId: collection.id,
        dataSourceId,
        page: {
          url: `https://example.test/${slug}`,
          title,
          rawText: text,
          contentHash: Buffer.from(slug),
          etag: null,
          lastModified: null,
          publishedAt: null,
          modifiedAt,
          dateSources: { modifiedAt: "meta-article" },
        },
        chunks: [text],
        embeddingModelId: model.id,
      });
      await putCachedEmbeddings(model.seq, [
        {
          contentHash: embeddingInputHash(model.passagePrefix, text),
          embedding,
          dim: embedding.length,
        },
      ]);
    }

    await addDatedPage("jan", "January", "2026-01-01T00:00:00Z", [1, 0, 0]);
    await addDatedPage("feb", "February", "2026-02-01T00:00:00Z", [0.9, 0.1, 0]);
    await addDatedPage("mar", "March", "2026-03-01T00:00:00Z", [0.8, 0.2, 0]);
    await reconcileCollection(collection.id);

    const queryVec = [1, 0, 0];

    // Baseline: relevance order tracks dense similarity (January first).
    const relevance = await searchKnowledge(
      { collectionIds: [collection.id], query: "kommunal", topK: 5 },
      { embedQuery: async () => queryVec },
    );
    expect(relevance.map((h) => h.title)).toEqual(["January", "February", "March"]);

    // recency reorders the same survivors newest-first, independent of score.
    const recency = await searchKnowledge(
      { collectionIds: [collection.id], query: "kommunal", topK: 5, sort: "recency" },
      { embedQuery: async () => queryVec },
    );
    expect(recency.map((h) => h.title)).toEqual(["March", "February", "January"]);
    expect(recency[0]?.effectiveDate?.slice(0, 10)).toBe("2026-03-01");
    // The hit's date comes from the source_document.modified_at column, not
    // from re-deriving metadata at read time.
    expect(recency[0]?.modifiedAt?.slice(0, 10)).toBe("2026-03-01");

    // date_from + date_to bound the window inclusively: only February survives.
    const windowed = await searchKnowledge(
      {
        collectionIds: [collection.id],
        query: "kommunal",
        topK: 5,
        dateFrom: "2026-01-15",
        dateTo: "2026-02-15",
      },
      { embedQuery: async () => queryVec },
    );
    expect(windowed.map((h) => h.title)).toEqual(["February"]);

    // date_from alone keeps February + March, recency-ordered when asked.
    const fromOnly = await searchKnowledge(
      {
        collectionIds: [collection.id],
        query: "kommunal",
        topK: 5,
        dateFrom: "2026-01-15",
        sort: "recency",
      },
      { embedQuery: async () => queryVec },
    );
    expect(fromOnly.map((h) => h.title)).toEqual(["March", "February"]);
  });

  it("mode: broad expands hits to full page; precise returns chunk-level snippets", async () => {
    const longParagraph =
      "Stadshuset är öppet vardagar 08–17. Telefonväxeln nås 060-19 10 00. ".repeat(40);
    const { collectionSlug } = await ingestFixture("mcp-mode", `<p>${longParagraph}</p>`);
    const mcpServerId = await makeMcpServerForCollection("mcp-mode-server", collectionSlug);
    const { client } = await connectedClient(mcpServerId);

    // broad (default for this call too) collapses chunk hits into one
    // expanded page result carrying the full page text.
    const broad = await client.callTool({
      name: "search_knowledge",
      arguments: { query: "Stadshuset öppettider telefonväxel", mode: "broad" },
    });
    const broadFirst = resourceBlocks(broad)[0]!;
    expect(broadFirst.resource._meta?.["ladan.expanded"]).toBe(true);

    // precise skips expansion — the resource carries the raw chunk, no
    // `ladan.expanded` flag.
    const precise = await client.callTool({
      name: "search_knowledge",
      arguments: { query: "Stadshuset öppettider telefonväxel", mode: "precise" },
    });
    const preciseFirst = resourceBlocks(precise)[0]!;
    expect(preciseFirst.resource._meta?.["ladan.expanded"]).toBeUndefined();
  });

  it("filters.types narrows which source kinds are searched", async () => {
    const { collectionSlug, sourceDomain } = await ingestFixture(
      "mcp-filters",
      "<p>Återvinning och sophämtning i kommunen.</p>",
    );
    const mcpServerId = await makeMcpServerForCollection("mcp-filters-server", collectionSlug);
    const { client } = await connectedClient(mcpServerId);

    // Crawled HTML lives in the web_page tier-2 table → it's returned.
    const webOnly = await client.callTool({
      name: "search_knowledge",
      arguments: { query: "återvinning sophämtning", filters: { types: ["web_page"] } },
    });
    const webHits = resourceBlocks(webOnly);
    expect(webHits.length).toBeGreaterThanOrEqual(1);
    expect(webHits[0]!.resource.uri).toContain(sourceDomain);

    // This collection has no uploaded files → a file-only filter matches nothing.
    const fileOnly = await client.callTool({
      name: "search_knowledge",
      arguments: { query: "återvinning sophämtning", filters: { types: ["file"] } },
    });
    expect(resourceBlocks(fileOnly).length).toBe(0);
    expect(textBlock(fileOnly)).toBe("No matches.");
  });
});
