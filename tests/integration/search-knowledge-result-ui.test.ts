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
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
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
    ...over,
  } as SearchHit;
}

describe("formatSearchKnowledgeResponse — structuredContent is opt-in", () => {
  it("omits structuredContent by default (wire shape unchanged)", () => {
    const result = formatSearchKnowledgeResponse([hit()]);
    expect(result.structuredContent).toBeUndefined();
    expect(result.content[0]!.type).toBe("text");
    expect(result.content.some((b) => b.type === "resource")).toBe(true);
  });

  it("emits structuredContent.hits when resultUi is set", () => {
    const result = formatSearchKnowledgeResponse(
      [hit(), hit({ title: "Kontakt", source_url: "https://kommun.example/kontakt", score: 0.4 })],
      { query: "öppettider", resultUi: true },
    );
    const sc = result.structuredContent as {
      query: string;
      hits: Array<{ title: string; uri: string; score: number; snippet: string }>;
    };
    expect(sc.query).toBe("öppettider");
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
