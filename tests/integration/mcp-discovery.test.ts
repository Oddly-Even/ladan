/**
 * Progressive tool discovery on a unified server (server-side mirror of the
 * Tool Search Tool). With discovery enabled, the endpoint exposes only
 * `search_tools` + `load_tools` (plus any pinned tools); member tools stay
 * hidden until `load_tools` activates them. Activation is recorded in Redis
 * keyed by session so it survives an instance rebuild (the stateless OAuth
 * reconstitute path).
 *
 * Driven over the in-process SDK Client + InMemoryTransport so one session
 * spans multiple calls (search → load → list) — the Inspector CLI does a
 * single method per session, which can't express this flow.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { createMcpServerFromTemplate, createUnifiedMcpServer } from "@/lib/mcp/mcp-servers";
import { redisConnection } from "@/lib/queue/connection";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the bundled `grounding` template.
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE mcp_server RESTART IDENTITY CASCADE`);
  const r = redisConnection();
  const keys = await r.keys("mcp:disc:*");
  if (keys.length > 0) await r.del(...keys);
});

function groundingParams(org: string) {
  return {
    organization_name: org,
    language: "sv-SE",
    timezone: "Europe/Stockholm",
    extra_context: `Org: ${org}.`,
  };
}

type TextBlock = { type: "text"; text: string };
function textOf(result: unknown): string {
  const content = (result as { content: Array<{ type: string }> }).content;
  const block = content.find((b): b is TextBlock => b.type === "text");
  if (!block) throw new Error(`no text block: ${JSON.stringify(content)}`);
  return block.text;
}

async function connectedClient(mcpServerId: string, sessionId?: string) {
  const server = await createMcpServerInstance({
    mcpServerId,
    ctx: {
      mcpServerId,
      mcpServerSlug: "disc-test",
      publicBaseUrl: "http://localhost:3001",
      caller: null,
    },
    sessionId,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  // Propagate a session id into the tool handler's `extra.sessionId` (the SDK
  // reads `transport.sessionId`), so `load_tools` records into Redis under it.
  if (sessionId) (serverTransport as { sessionId?: string }).sessionId = sessionId;
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return client;
}

/** Build a unified server bundling two grounding members (alpha + beta). */
async function makeUnified(discoveryConfig: { enabled: boolean; pinned: string[] } | null) {
  const alpha = await createMcpServerFromTemplate({
    slug: "d-alpha",
    name: "Alpha grounding",
    templateId: "grounding",
    parameterValues: groundingParams("Alpha kommun"),
    auth: { mode: "none" },
  });
  const beta = await createMcpServerFromTemplate({
    slug: "d-beta",
    name: "Beta grounding",
    templateId: "grounding",
    parameterValues: groundingParams("Beta kommun"),
    auth: { mode: "none" },
  });
  return createUnifiedMcpServer({
    slug: "d-hub",
    name: "Hub",
    members: [
      { serverId: alpha.id, prefix: "alpha" },
      { serverId: beta.id, prefix: "beta" },
    ],
    discoveryConfig,
    auth: { mode: "none" },
  });
}

describe("Unified MCP server — progressive tool discovery", () => {
  it("hides member tools behind the search_tools/load_tools surface", async () => {
    const unified = await makeUnified({ enabled: true, pinned: [] });
    const client = await connectedClient(unified.id);

    const tools = (await client.listTools()).tools;
    const names = tools.map((t) => t.name);
    expect(names).toContain("search_tools");
    expect(names).toContain("load_tools");
    expect(names).not.toContain("alpha__get_chat_grounding");
    expect(names).not.toContain("beta__get_chat_grounding");
    // Meta-tool titles localize from MCP_DEFAULT_LOCALE (default "sv"); see
    // src/lib/mcp/i18n/tool-titles.ts and discovery.ts.
    expect(tools.find((t) => t.name === "search_tools")?.title).toBe("Sök verktyg");
    expect(tools.find((t) => t.name === "load_tools")?.title).toBe("Ladda verktyg");
  });

  it("keeps pinned tools visible from the start", async () => {
    const unified = await makeUnified({ enabled: true, pinned: ["alpha__get_chat_grounding"] });
    const client = await connectedClient(unified.id);

    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("alpha__get_chat_grounding");
    expect(names).not.toContain("beta__get_chat_grounding");
  });

  it("search_tools with an empty query nudges to search without dumping the catalog", async () => {
    const unified = await makeUnified({ enabled: true, pinned: [] });
    const client = await connectedClient(unified.id);

    const browse = await client.callTool({ name: "search_tools", arguments: {} });
    const text = textOf(browse);
    // States the tool count (so the model knows tools exist) and prompts a
    // keyword search — but does NOT list/flood the catalog, and never dead-ends.
    expect(text).toContain("2 tool");
    expect(text.toLowerCase()).not.toContain("no matching tools");
    expect(text).not.toContain("alpha__get_chat_grounding");
    expect(text).not.toContain("beta__get_chat_grounding");
  });

  it("search_tools surfaces a hidden tool without listing it; load_tools reveals it", async () => {
    const unified = await makeUnified({ enabled: true, pinned: [] });
    const client = await connectedClient(unified.id);

    const search = await client.callTool({
      name: "search_tools",
      arguments: { query: "grounding context" },
    });
    const searchText = textOf(search);
    expect(searchText).toMatch(/get_chat_grounding/);

    // Search is read-only — the tool list is unchanged after it.
    const afterSearch = (await client.listTools()).tools.map((t) => t.name);
    expect(afterSearch).not.toContain("beta__get_chat_grounding");

    const load = await client.callTool({
      name: "load_tools",
      arguments: { names: ["beta__get_chat_grounding"] },
    });
    expect(textOf(load).toLowerCase()).toContain("activated");

    const afterLoad = (await client.listTools()).tools.map((t) => t.name);
    expect(afterLoad).toContain("beta__get_chat_grounding");
    expect(afterLoad).not.toContain("alpha__get_chat_grounding");

    // The revealed tool is callable and routes to the right member.
    const call = await client.callTool({
      name: "beta__get_chat_grounding",
      arguments: {},
    });
    expect(textOf(call)).toContain("Beta kommun");
  });

  it("persists loaded tools in Redis and restores them on a rebuilt session", async () => {
    const unified = await makeUnified({ enabled: true, pinned: [] });
    const sessionId = "disc-session-1";

    // Session 1: load a tool, which records it in Redis under the session id.
    const client1 = await connectedClient(unified.id, sessionId);
    await client1.callTool({
      name: "load_tools",
      arguments: { names: ["alpha__get_chat_grounding"] },
    });
    const stored = await redisConnection().smembers(`mcp:disc:${unified.id}:${sessionId}`);
    expect(stored).toContain("alpha__get_chat_grounding");

    // A freshly rebuilt instance for the same session restores the loaded tool
    // at build time (the OAuth reconstitute path) — no second load_tools call.
    const client2 = await connectedClient(unified.id, sessionId);
    const names = (await client2.listTools()).tools.map((t) => t.name);
    expect(names).toContain("alpha__get_chat_grounding");
    expect(names).not.toContain("beta__get_chat_grounding");
  });
});
