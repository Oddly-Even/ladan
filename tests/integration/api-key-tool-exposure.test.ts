/**
 * Grant-level tool-exposure toggle: an api_key's `toolExposure` decides whether
 * an otherwise-flat MCP endpoint lists its tools up front (`flat`) or hides them
 * behind the `search_tools`/`load_tools` discovery handshake (`discovery`).
 *
 * Verified at the per-request server build against a real `knowledge` template
 * server (which carries no server-level discoveryConfig, so the grant is the
 * sole driver):
 *   - `flat` ⇒ tools/list shows the materialized tools, no meta-tools;
 *   - `discovery` ⇒ tools/list shows only search_tools + load_tools, and the
 *     real tools appear after load_tools activates them.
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
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_mcp_server, api_key_collection, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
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
  toolExposure: "flat" | "discovery" | "code",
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
      keyCeiling: { collectionIds: null, capabilities: null, toolExposure },
    },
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

describe("grant-level tool-exposure toggle", () => {
  it("flat exposure lists the materialized tools and no discovery meta-tools", async () => {
    const server = await makeServer();
    const names = await withClient(server, "flat", async (client) => {
      const tools = await client.listTools();
      return tools.tools.map((t) => t.name);
    });
    expect(names).toContain("search_knowledge");
    expect(names).toContain("browse_documents");
    expect(names).not.toContain("search_tools");
    expect(names).not.toContain("load_tools");
  });

  it("discovery exposure hides the tools behind search_tools/load_tools until loaded", async () => {
    const server = await makeServer();
    await withClient(server, "discovery", async (client) => {
      const initial = (await client.listTools()).tools.map((t) => t.name);
      expect(initial).toEqual(expect.arrayContaining(["search_tools", "load_tools"]));
      expect(initial).not.toContain("search_knowledge");
      expect(initial).not.toContain("browse_documents");

      // Activate one hidden tool; it then appears in tools/list.
      await client.callTool({ name: "load_tools", arguments: { names: ["search_knowledge"] } });
      const afterLoad = (await client.listTools()).tools.map((t) => t.name);
      expect(afterLoad).toContain("search_knowledge");
      expect(afterLoad).not.toContain("browse_documents");
    });
  });

  it("code exposure replaces the tools with the code-mode search_docs/run_code surface", async () => {
    const server = await makeServer();
    const names = await withClient(server, "code", async (client) => {
      const tools = await client.listTools();
      return tools.tools.map((t) => t.name);
    });
    expect(names).toEqual(expect.arrayContaining(["search_docs", "run_code"]));
    expect(names).not.toContain("search_knowledge");
    expect(names).not.toContain("browse_documents");
  });
});
