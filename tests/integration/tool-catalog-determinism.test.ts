/**
 * `tools/list` determinism — the catalog must be byte-identical across calls
 * and fresh sessions, and member tools must arrive in sorted name order with
 * meta-tools appended last. Guards two things:
 *   - the ORDER BY on collection reads (an un-ORDERed read used to leak
 *     Postgres row order into retrieval-tool descriptions via the corpus
 *     scope suffix, so identical `tools/list` calls returned different bytes);
 *   - the stable sort in `buildToolDefinitions`.
 * Deterministic catalogs are what let connected LLM clients reuse their
 * prompt cache across turns (MCP 2026-07-28 makes this a SHOULD).
 *
 * The management mount runs in discovery mode; its per-session loaded-set
 * means cross-session invariance only holds for SAME-state sessions (fresh vs
 * fresh). Full cross-session invariance is the 2026-07-28 list-endpoint rule
 * and lands with the discovery redesign (deferred Track C5) — this test pins
 * the same-state contract until then.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createApiKey } from "@/lib/auth/api-keys";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { attachServiceChannel, createService } from "@/lib/services/store";
import { closeQueueConnections } from "@/lib/queue/queues";
import { startMcpRouteServer, type McpRouteServer } from "../helpers/mcp-route-server";
import { TEST_MCP_PROTOCOL_VERSION } from "../helpers/mcp-protocol";
import "@/mcp-templates";

const DIM = 1536;

let httpServer: McpRouteServer;

afterAll(async () => {
  await httpServer?.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  httpServer ??= await startMcpRouteServer();
  await db.execute(
    sql`TRUNCATE service, service_channel, service_collection, api_key, api_key_collection, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );
});

type ToolEntry = { name: string; description?: string };

async function listTools(url: string, bearer: string | null): Promise<ToolEntry[]> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
  };
  const init = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: TEST_MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "determinism-test", version: "1.0.0" },
      },
    }),
  });
  expect(init.status).toBe(200);
  const sessionId = init.headers.get("mcp-session-id");
  expect(sessionId).toBeTruthy();
  const list = await fetch(url, {
    method: "POST",
    headers: { ...headers, "mcp-session-id": sessionId! },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  });
  expect(list.status).toBe(200);
  const body = (await list.json()) as { result?: { tools?: ToolEntry[] } };
  const tools = body.result?.tools;
  expect(Array.isArray(tools)).toBe(true);
  return tools!;
}

/**
 * Collections created deliberately OUT of name order so a missing ORDER BY
 * would have to get lucky with insertion-ordered heap reads to pass.
 */
async function publishChannelOverCollections() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Determinism",
    apiKey: "sk-test-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "Embed determinism",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const names = ["Zebra", "Mellansel", "Avlopp", "Skola", "Bygglov", "Omsorg"];
  const ids: string[] = [];
  for (const name of names) {
    const c = await createCollection({
      slug: name.toLowerCase(),
      name,
      embeddingModelId: model.id,
    });
    ids.push(c.id);
  }
  const svc = await createService({ slug: "det-svc", name: "det-svc" });
  const grant = await createApiKey({
    name: "det channel",
    surfaces: ["mcp"],
    collectionIds: ids,
  });
  const channel = await attachServiceChannel(svc.id, grant.id, "det-svc", "direct_mcp", {});
  return { channel, grant };
}

describe("tools/list determinism", () => {
  it("returns a byte-identical catalog across fresh sessions on a runtime channel", async () => {
    const { channel, grant } = await publishChannelOverCollections();
    const url = httpServer.runtimeEndpoint(channel.channelRef);

    const first = await listTools(url, grant.cleartext);
    const second = await listTools(url, grant.cleartext);

    // Deep equality over the FULL entries — descriptions included. This is
    // what catches unordered collection reads leaking into scope suffixes.
    expect(second).toEqual(first);

    // The corpus scope suffix names at most 4 collections; with 6 configured
    // it must pick the same leading names every time, in name order.
    const search = first.find((t) => t.name === "search_knowledge");
    expect(search?.description ?? "").toContain("Avlopp");
    expect(search?.description ?? "").toContain("(+");
    expect(search?.description ?? "").not.toContain("Zebra");
  });

  it("lists member tools in sorted name order", async () => {
    const { channel, grant } = await publishChannelOverCollections();
    const names = (
      await listTools(httpServer.runtimeEndpoint(channel.channelRef), grant.cleartext)
    ).map((t) => t.name);
    expect(names).toEqual([...names].sort());
  });

  it("returns a byte-identical catalog across fresh sessions on the management mount", async () => {
    const admin = await createApiKey({
      name: "admin",
      surfaces: ["mcp"],
      capabilities: ["management"],
    });
    const url = httpServer.endpoint("management");
    const first = await listTools(url, admin.cleartext);
    const second = await listTools(url, admin.cleartext);
    expect(second).toEqual(first);

    // Discovery meta-tools are appended after the pinned members.
    const names = first.map((t) => t.name);
    const memberNames = names.filter((n) => n !== "search_tools" && n !== "load_tools");
    expect(names).toEqual([...memberNames, "search_tools", "load_tools"]);
  });
});
