/**
 * Opt-in `result_ui` for the knowledge template / `search_knowledge` tool.
 *
 *  1. `formatSearchKnowledgeResponse` only emits `structuredContent` when
 *     `resultUi` is set — the default wire shape (and its golden) is unchanged.
 *  2. A `result_ui` knowledge server advertises `_meta.ui.resourceUri` on
 *     `tools/list` and serves the search-results MCP App at that `ui://` URI
 *     (driven through the live endpoint with the Inspector; no crawl/embedding
 *     needed for tools/list + resources/read).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { _resetConfigCache } from "@/lib/config";
import {
  formatSearchKnowledgeResponse,
  SEARCH_RESULTS_RESOURCE_URI,
} from "@/lib/mcp/tools/search-knowledge";
import type { SearchHit } from "@/lib/mcp/search-service";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { closeQueueConnections } from "@/lib/queue/queues";
import { startMcpRouteServer, type McpRouteServer } from "../helpers/mcp-route-server";
import {
  runInspector,
  type ResourceReadResult,
  type ToolsListResult,
} from "../helpers/mcp-inspector";
import "@/mcp-templates";

function hit(over: Partial<SearchHit> = {}): SearchHit {
  return {
    text: "Stadshuset har öppet måndag till fredag 08-17.",
    source_url: "https://kommun.example/oppettider",
    title: "Öppettider",
    score: 0.9,
    sourceType: "crawl-page",
    sourceId: "src-1",
    chunkId: "chunk-1",
    sourceDocumentId: "source-document-1",
    mimeType: "text/html",
    crawledAt: null,
    authorityTier: "general_web",
    ...over,
  } as SearchHit;
}

describe("formatSearchKnowledgeResponse — structuredContent.citations", () => {
  it("always emits the uniform citations array; the app's hits/query stay opt-in", () => {
    const result = formatSearchKnowledgeResponse([hit()]);
    const sc = result.structuredContent as {
      citations: Array<{ n: number; title: string | null; source_url: string; score: number }>;
      hits?: unknown;
      query?: unknown;
    };
    // Uniform citation contract — same shape overview/deep_research/qa emit.
    expect(sc.citations).toHaveLength(1);
    expect(sc.citations[0]).toMatchObject({
      n: 1,
      title: "Öppettider",
      source_url: "https://kommun.example/oppettider",
    });
    expect(typeof sc.citations[0]!.score).toBe("number");
    // The search-results MCP App's cards stay gated behind resultUi.
    expect(sc.hits).toBeUndefined();
    expect(sc.query).toBeUndefined();
    // Resource blocks lead; the only trailing text block is the Provenance
    // envelope line (Coverage rides only when scope info is passed).
    const resourceBlocks = result.content.filter((b) => b.type === "resource");
    const textBlocks = result.content.filter((b) => b.type === "text") as { text?: string }[];
    expect(resourceBlocks).toHaveLength(1);
    expect(textBlocks.every((b) => /^Provenance: /.test(b.text ?? ""))).toBe(true);
    const block = resourceBlocks[0] as { resource: { text: string } };
    expect(block.resource.text).toMatch(/^\*\*Öppettider\*\*/);
    expect(block.resource.text).toContain("Stadshuset har öppet");
  });

  it("emits an empty citations array on a zero-hits result", () => {
    const result = formatSearchKnowledgeResponse([]);
    const sc = result.structuredContent as { citations: unknown[] };
    expect(sc.citations).toEqual([]);
    expect(result.content).toEqual([{ type: "text", text: "No matches." }]);
  });

  it("mirrors each inline image as a typed resource_link (audience user, dedup-able by url)", () => {
    const imgUrl = "https://host.example/api/assets/abc.png?sig=zzz";
    const result = formatSearchKnowledgeResponse([
      hit({ text: `Se bilden nedan.\n\n![En ritning](${imgUrl})` }),
    ]);

    // The citation resource is audience user+assistant and keeps the inline token.
    const res = result.content.find((b) => b.type === "resource") as {
      annotations?: { audience?: string[] };
      resource: { mimeType?: string; text: string };
    };
    expect(res.annotations?.audience).toEqual(["user", "assistant"]);
    expect(res.resource.mimeType).toBe("text/markdown");
    expect(res.resource.text).toContain(`![En ritning](${imgUrl})`);

    // …plus a typed resource_link for the image: same URL verbatim (so a host
    // can dedup against the inline token), image mimeType, display-only.
    const link = result.content.find((b) => b.type === "resource_link") as {
      uri: string;
      name: string;
      mimeType?: string;
      annotations?: { audience?: string[] };
    };
    expect(link).toBeTruthy();
    expect(link.uri).toBe(imgUrl);
    expect(link.name).toBe("En ritning");
    expect(link.mimeType).toBe("image/png");
    expect(link.annotations?.audience).toEqual(["user"]);
  });

  it("emits structuredContent.hits when resultUi is set", () => {
    const result = formatSearchKnowledgeResponse(
      [hit(), hit({ title: "Kontakt", source_url: "https://kommun.example/kontakt", score: 0.4 })],
      { query: "öppettider", resultUi: true },
    );
    const sc = result.structuredContent as {
      query: string;
      hits: Array<{ title: string; uri: string; score: number; snippet: string }>;
      citations: Array<{ n: number; source_url: string }>;
    };
    expect(sc.query).toBe("öppettider");
    // The uniform citations array rides alongside the app's hits cards.
    expect(sc.citations).toHaveLength(2);
    expect(sc.citations[1]).toMatchObject({ n: 2, source_url: "https://kommun.example/kontakt" });
    expect(sc.hits).toHaveLength(2);
    expect(sc.hits[0]).toMatchObject({
      title: "Öppettider",
      uri: "https://kommun.example/oppettider",
    });
    expect(typeof sc.hits[0]!.score).toBe("number");
    expect(sc.hits[0]!.snippet.length).toBeGreaterThan(0);
    // The model-facing content blocks are still present alongside it.
    expect(result.content.some((b) => b.type === "resource")).toBe(true);
  });
});

describe("formatSearchKnowledgeResponse — configurable response cap", () => {
  // Three sizeable hits so a small cap forces the drop-loop to shed some.
  function bigHits() {
    const body = "x".repeat(2000);
    return [
      hit({ text: body, score: 0.9, title: "A", source_url: "https://k.example/a" }),
      hit({ text: body, score: 0.5, title: "B", source_url: "https://k.example/b" }),
      hit({ text: body, score: 0.1, title: "C", source_url: "https://k.example/c" }),
    ];
  }

  afterEach(() => {
    delete process.env.SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES;
    _resetConfigCache();
  });

  it("honors an explicit capBytes — keeps all hits under a roomy cap", () => {
    const result = formatSearchKnowledgeResponse(bigHits(), { capBytes: 64_000 });
    expect(result.content.filter((b) => b.type === "resource")).toHaveLength(3);
    expect(result._meta?.["ladan.truncated"]).toBeUndefined();
  });

  it("honors an explicit capBytes — drops lowest-score hits and flags truncation", () => {
    const result = formatSearchKnowledgeResponse(bigHits(), { capBytes: 3_000 });
    const resources = result.content.filter((b) => b.type === "resource");
    expect(resources.length).toBeGreaterThanOrEqual(1);
    expect(resources.length).toBeLessThan(3);
    expect(result._meta?.["ladan.truncated"]).toBe(true);
    // The drop-loop actually brought the serialized payload under the cap.
    expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThanOrEqual(3_000);
  });

  it("zero hits under a roomy cap: no resources, no truncation flag", () => {
    const result = formatSearchKnowledgeResponse([], { capBytes: 64_000 });
    expect(result.content.filter((b) => b.type === "resource")).toHaveLength(0);
    expect(result._meta?.["ladan.truncated"]).toBeUndefined();
  });

  it("returns the zero-hit shape when no prefix fits a pathologically small cap", () => {
    const result = formatSearchKnowledgeResponse(bigHits(), { capBytes: 16 });
    // All hits dropped; the zero-hit sentinel shape (which carries no _meta —
    // its builder returns before the truncated flag is attached) comes back
    // even though it itself exceeds such a tiny cap.
    expect(result.content.filter((b) => b.type === "resource")).toHaveLength(0);
    expect(result.isError).toBe(false);
  });

  it("defaults the cap from the SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES env var", () => {
    process.env.SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES = "3000";
    _resetConfigCache();
    // No capBytes option → the formatter must read the configured value.
    const result = formatSearchKnowledgeResponse(bigHits());
    expect(result.content.filter((b) => b.type === "resource").length).toBeLessThan(3);
    expect(result._meta?.["ladan.truncated"]).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThanOrEqual(3_000);
  });
});

describe("knowledge result_ui — MCP App over the Inspector", () => {
  let httpServer: McpRouteServer;

  beforeAll(async () => {
    httpServer = await startMcpRouteServer();
  });
  afterAll(async () => {
    await httpServer.close();
    await closeQueueConnections();
  });
  beforeEach(async () => {
    await db.execute(
      sql`TRUNCATE mcp_server, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
    );
  });

  async function knowledgeServer(slug: string, resultUi: boolean) {
    const cred = await createProviderCredential({
      kind: "openai",
      label: `${slug}-cred`,
      apiKey: `sk-test-${slug}-XXXX`,
    });
    const model = await createEmbeddingModel({
      name: `${slug}-model`,
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: 1536,
    });
    const collection = await createCollection({
      slug: `${slug}-col`,
      name: `Collection ${slug}`,
      embeddingModelId: model.id,
    });
    return createMcpServerFromTemplate({
      slug,
      name: `Knowledge ${slug}`,
      templateId: "knowledge",
      parameterValues: { collections: [collection.slug], result_ui: resultUi },
      auth: { mode: "none" },
    });
  }

  it("advertises _meta.ui.resourceUri on tools/list when result_ui is on", async () => {
    const server = await knowledgeServer("knowledge-ui", true);
    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "tools/list",
    })) as ToolsListResult;

    const tool = out.tools.find((t) => t.name === "search_knowledge");
    expect(tool).toBeDefined();
    expect(tool!._meta?.ui?.resourceUri).toBe(SEARCH_RESULTS_RESOURCE_URI);
  });

  it("does not advertise the UI when result_ui is off", async () => {
    const server = await knowledgeServer("knowledge-plain", false);
    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "tools/list",
    })) as ToolsListResult;

    const tool = out.tools.find((t) => t.name === "search_knowledge");
    expect(tool!._meta?.ui?.resourceUri).toBeUndefined();
  });

  it("serves the search-results app at its ui:// resource", async () => {
    const server = await knowledgeServer("knowledge-res", true);
    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "resources/read",
      resourceUri: SEARCH_RESULTS_RESOURCE_URI,
    })) as ResourceReadResult;

    const contents = out.contents.find((c) => c.uri === SEARCH_RESULTS_RESOURCE_URI);
    expect(contents?.mimeType).toBe("text/html;profile=mcp-app");
    expect(contents?.text).toContain("<!doctype html>");
    expect(contents?.text).toContain("search-results/cards");
    expect(contents?.text).toContain("<style>");
    expect(contents?.text).toContain(".result-card");
  });
});
