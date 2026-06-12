/**
 * Connect-time tool exposure: the `exposure` option on
 * `createMcpServerInstance` (the in-process mirror of the wire's `?tools=`
 * query param) decides whether an otherwise-flat MCP endpoint lists its tools
 * up front (`flat`), hides them behind the `search_tools`/`load_tools`
 * discovery handshake (`discovery`), exposes the code-mode
 * `search_docs`/`run_code` surface (`code`), or a combination.
 *
 * Verified at the per-request server build against a real `knowledge` template
 * server (discovery is never its default, but the template declares defensive
 * pins that apply whenever discovery is requested):
 *   - `["flat"]` ⇒ tools/list shows the materialized tools, no meta-tools;
 *   - `["discovery"]` ⇒ tools/list shows search_tools + load_tools + the
 *     pinned primary tools; the rest appear after search_tools auto-activates
 *     them or load_tools activates them by name;
 *   - `["code"]` ⇒ only search_docs + run_code;
 *   - `["flat","code"]` ⇒ the union: members AND the code meta-tools, with
 *     run_code reaching the same members;
 *   - `["discovery","code"]` ⇒ both handshakes over hidden members.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createMcpServerFromTemplate, type McpServerPublic } from "@/lib/mcp/mcp-servers";
import { createMcpServerInstance } from "@/lib/mcp/server";
import type { ExposureMode } from "@/lib/mcp/exposure";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_collection, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function makeServer(): Promise<McpServerPublic> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Exposure test",
    apiKey: "sk-test-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "Test embedding model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  await createCollection({ slug: "a", name: "A", embeddingModelId: model.id });
  return createMcpServerFromTemplate({
    slug: "exposure-knowledge",
    name: "Exposure knowledge",
    templateId: "knowledge",
    parameterValues: { collections: ["a"], enable_browse_documents: true },
    auth: { mode: "api_key" },
  });
}

async function withClient<T>(
  server: McpServerPublic,
  exposure: ExposureMode[] | null,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const instance = await createMcpServerInstance({
    mcpServerId: server.id,
    ctx: {
      mcpServerId: server.id,
      mcpServerSlug: server.slug,
      publicBaseUrl: "http://localhost:3001",
      caller: null,
    },
    access: {
      apiKeyId: "11111111-1111-1111-1111-111111111111",
      identity: null,
      keyCeiling: { collectionIds: null, capabilities: null },
    },
    exposure,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await instance.connect(serverTransport);
  const client = new Client({ name: "exposure-test", version: "1.0.0" });
  await client.connect(clientTransport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

describe("connect-time tool exposure", () => {
  it("flat exposure lists the materialized tools and no meta-tools", async () => {
    const server = await makeServer();
    const names = await withClient(server, ["flat"], async (client) => {
      const tools = await client.listTools();
      return tools.tools.map((t) => t.name);
    });
    expect(names).toContain("search_knowledge");
    expect(names).toContain("browse_documents");
    expect(names).not.toContain("search_tools");
    expect(names).not.toContain("load_tools");
    expect(names).not.toContain("run_code");
  });

  it("the server default for a non-discovery template is flat", async () => {
    const server = await makeServer();
    const names = await withClient(server, null, async (client) => {
      const tools = await client.listTools();
      return tools.tools.map((t) => t.name);
    });
    expect(names).toContain("search_knowledge");
    expect(names).not.toContain("search_tools");
    expect(names).not.toContain("run_code");
  });

  it("discovery exposure keeps the pinned primary tools visible and hides the rest until loaded", async () => {
    const server = await makeServer();
    await withClient(server, ["discovery"], async (client) => {
      const initial = (await client.listTools()).tools.map((t) => t.name);
      expect(initial).toEqual(expect.arrayContaining(["search_tools", "load_tools"]));
      // The knowledge template pins its primary tools so a discovery client
      // can reach the knowledge without the meta-tool handshake.
      expect(initial).toContain("search_knowledge");
      expect(initial).toContain("what_i_can_help_with");
      expect(initial).not.toContain("browse_documents");

      // Activate one hidden tool by exact name; it then appears in tools/list.
      await client.callTool({ name: "load_tools", arguments: { names: ["browse_documents"] } });
      const afterLoad = (await client.listTools()).tools.map((t) => t.name);
      expect(afterLoad).toContain("browse_documents");
    });
  });

  it("search_tools auto-activates its top hits", async () => {
    const server = await makeServer();
    await withClient(server, ["discovery"], async (client) => {
      expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("browse_documents");
      const res = await client.callTool({
        name: "search_tools",
        arguments: { query: "browse documents by metadata" },
      });
      const text = (res as { content: { text?: string }[] }).content[0]?.text ?? "";
      expect(text).toContain("browse_documents");
      expect(text).toContain("now active");
      // The hit is callable without a load_tools round-trip.
      const afterSearch = (await client.listTools()).tools.map((t) => t.name);
      expect(afterSearch).toContain("browse_documents");
    });
  });

  it("a no-match search_tools query returns the catalog instead of a dead end", async () => {
    const server = await makeServer();
    await withClient(server, ["discovery"], async (client) => {
      const res = await client.callTool({
        name: "search_tools",
        arguments: { query: "xyzzy frobnicate" },
      });
      const text = (res as { content: { text?: string }[] }).content[0]?.text ?? "";
      expect(text).toContain("No tool matched");
      // Small catalog ⇒ every tool listed by name, so the model can re-orient.
      expect(text).toContain("browse_documents");
      expect(text).toContain("search_knowledge");
    });
  });

  it("code exposure replaces the tools with the code-mode search_docs/run_code surface", async () => {
    const server = await makeServer();
    const names = await withClient(server, ["code"], async (client) => {
      const tools = await client.listTools();
      return tools.tools.map((t) => t.name);
    });
    expect(names).toEqual(expect.arrayContaining(["search_docs", "run_code"]));
    expect(names).not.toContain("search_knowledge");
    expect(names).not.toContain("browse_documents");
  });

  it("flat,code exposes the union and run_code reaches the members", async () => {
    const server = await makeServer();
    await withClient(server, ["flat", "code"], async (client) => {
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(["search_docs", "run_code"]));
      expect(names).toContain("search_knowledge");
      expect(names).toContain("browse_documents");

      // The sandbox bridges the same members: browse_documents takes no
      // required args and hits only the (empty) DB, so it runs end-to-end.
      const res = (await client.callTool({
        name: "run_code",
        arguments: { code: "return await codemode.browse_documents({});" },
      })) as { isError?: boolean };
      expect(res.isError ?? false).toBe(false);

      // The combined instructions must not claim the members are off the wire.
      const instructions = client.getInstructions() ?? "";
      expect(instructions).toContain("also exposed as individual wire tools");
    });
  });

  it("discovery,code keeps unpinned members hidden but adds the code meta-tools", async () => {
    const server = await makeServer();
    await withClient(server, ["discovery", "code"], async (client) => {
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).toEqual(
        expect.arrayContaining(["search_tools", "load_tools", "search_docs", "run_code"]),
      );
      // Pins apply (discovery is active); unpinned members stay hidden.
      expect(names).toContain("search_knowledge");
      expect(names).not.toContain("browse_documents");

      // load_tools still works on the hidden handles.
      await client.callTool({ name: "load_tools", arguments: { names: ["browse_documents"] } });
      const afterLoad = (await client.listTools()).tools.map((t) => t.name);
      expect(afterLoad).toContain("browse_documents");
    });
  });
});
