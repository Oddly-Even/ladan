/**
 * The optional `clarify` tool on the knowledge template.
 *
 *  1. `buildClarifyResult` — the pure handler: a first call returns the
 *     question + options as text fallback + `structuredContent`; the widget's
 *     re-invocation (`selected` set) returns the "User selected: …" text the
 *     model reads.
 *  2. Wire contract via the MCP Inspector: a knowledge server with
 *     `enable_clarify: true` advertises `clarify` with `_meta.ui.resourceUri`
 *     and serves the app at that `ui://` URI; with it off, the tool is absent.
 *
 * The tool-call path with nested `options` is covered by (1) — the Inspector
 * CLI's `--tool-arg` only takes primitives, so it can't pass the options array.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  buildClarifyResult,
  CLARIFY_RESOURCE_URI,
  MCP_APP_MIME_TYPE,
} from "@/lib/mcp/tools/clarify";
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

const OPTIONS = [
  { label: "Parking permit", value: "parking" },
  { label: "Building permit", value: "building" },
];

describe("buildClarifyResult — pure handler", () => {
  it("returns the question + options as text fallback + structuredContent on the first call", () => {
    const result = buildClarifyResult({
      question: "Which permit did you mean?",
      options: OPTIONS,
      allowOther: true,
    });
    const text = result.content[0]!.text;
    expect(text).toContain("Which permit did you mean?");
    expect(text).toContain("Parking permit");
    expect(text).toContain("[parking]");
    expect(text).toContain("(other"); // allowOther adds the free-text line
    expect(result.structuredContent).toMatchObject({
      question: "Which permit did you mean?",
      allowOther: true,
    });
    expect(result.structuredContent.selected).toBeUndefined();
  });

  it("resolves the option label in the 'User selected' text when selected is set", () => {
    const result = buildClarifyResult({
      question: "Which permit?",
      options: OPTIONS,
      allowOther: true,
      selected: "building",
    });
    expect(result.content[0]!.text).toBe("User selected: Building permit (building)");
    expect(result.structuredContent.selected).toBe("building");
  });

  it("falls back to 'User answered' for a free-text value not in the options", () => {
    const result = buildClarifyResult({
      question: "Which permit?",
      options: OPTIONS,
      allowOther: true,
      selected: "food truck permit",
    });
    expect(result.content[0]!.text).toBe("User answered: food truck permit");
  });

  it("omits the free-text line when allowOther is false", () => {
    const result = buildClarifyResult({
      question: "Which permit?",
      options: OPTIONS,
      allowOther: false,
    });
    expect(result.content[0]!.text).not.toContain("(other");
  });
});

describe("knowledge clarify — MCP App over the Inspector", () => {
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

  async function knowledgeServer(slug: string, enableClarify: boolean) {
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
      parameterValues: { collections: [collection.slug], enable_clarify: enableClarify },
      auth: { mode: "none" },
    });
  }

  it("advertises clarify with _meta.ui.resourceUri on tools/list when enabled", async () => {
    const server = await knowledgeServer("clarify-on", true);
    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "tools/list",
    })) as ToolsListResult;

    const tool = out.tools.find((t) => t.name === "clarify");
    expect(tool).toBeDefined();
    expect(tool!._meta?.ui?.resourceUri).toBe(CLARIFY_RESOURCE_URI);
  });

  it("does not expose clarify when the toggle is off", async () => {
    const server = await knowledgeServer("clarify-off", false);
    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "tools/list",
    })) as ToolsListResult;

    expect(out.tools.find((t) => t.name === "clarify")).toBeUndefined();
    // sanity: the default search tool is still there
    expect(out.tools.find((t) => t.name === "search_knowledge")).toBeDefined();
  });

  it("serves the clarify app at its ui:// resource", async () => {
    const server = await knowledgeServer("clarify-res", true);
    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "resources/read",
      resourceUri: CLARIFY_RESOURCE_URI,
    })) as ResourceReadResult;

    const contents = out.contents.find((c) => c.uri === CLARIFY_RESOURCE_URI);
    expect(contents?.mimeType).toBe(MCP_APP_MIME_TYPE);
    expect(contents?.text).toContain("<!doctype html>");
    expect(contents?.text).toContain("knowledge/clarify");
    expect(contents?.text).toContain("<style>");
    expect(contents?.text).toContain(".clarify-option");
  });
});
