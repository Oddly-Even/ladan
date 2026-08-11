/**
 * Parity between the two endpoint generations: whatever a template endpoint
 * serves for a capability, the derived runtime surface must serve for a
 * channel granting that capability. Guards the consolidation invariant in
 * docs/runtime-endpoint.md ("the runtime surface cannot drift from the
 * template surface") for the corpus-FREE kinds, which are the ones that ever
 * drifted: the dataportal trio and `get_chat_grounding` were template-only,
 * so an openData-preset service published a channel serving none of its
 * declared activity.
 *
 * Wire-level checks: both families run over real streamable HTTP on the same
 * loopback route server, and the template side's tool list is diffed against
 * the runtime side's — not hand-pinned name lists on both sides.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createApiKey } from "@/lib/auth/api-keys";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { attachServiceChannel, createService } from "@/lib/services/store";
import { closeQueueConnections } from "@/lib/queue/queues";
import { startMcpRouteServer, type McpRouteServer } from "../helpers/mcp-route-server";
import { mintApiKeyForServer } from "../helpers/api-key";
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
    sql`TRUNCATE service, service_channel, service_collection, mcp_server, api_key, api_key_collection, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );
});

type JsonRpcCall = { method: string; params?: Record<string, unknown> };

async function rpc(
  url: string,
  bearer: string,
  call: JsonRpcCall,
  sessionId?: string,
): Promise<{ status: number; body: Record<string, unknown>; sessionId: string | null }> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...call }),
  });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text.length > 0 ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }
  return { status: res.status, body, sessionId: res.headers.get("mcp-session-id") };
}

const INITIALIZE: JsonRpcCall = {
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "parity-test", version: "1.0.0" },
  },
};

/** Initialize + tools/list in one step; returns the sorted wire tool names. */
async function listTools(url: string, bearer: string): Promise<string[]> {
  const init = await rpc(url, bearer, INITIALIZE);
  expect(init.status).toBe(200);
  const sid = init.sessionId!;
  const list = await rpc(url, bearer, { method: "tools/list" }, sid);
  expect(list.status).toBe(200);
  const result = list.body.result as { tools?: { name: string }[] } | undefined;
  return (result?.tools ?? []).map((t) => t.name).sort();
}

async function makeCollection(slug: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `Parity ${slug}`,
    apiKey: "sk-test-XXXX",
  });
  const model = await createEmbeddingModel({
    name: `Embed ${slug}`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  return createCollection({ slug, name: slug.toUpperCase(), embeddingModelId: model.id });
}

/** A published service channel: `collectionIds` + explicit capability scope. */
async function publishChannel(opts: {
  slug: string;
  collectionIds: string[];
  capabilities: NonNullable<Parameters<typeof createApiKey>[0]["capabilities"]>;
}) {
  const svc = await createService({ slug: opts.slug, name: opts.slug });
  const grant = await createApiKey({
    name: `${opts.slug} channel`,
    surfaces: ["mcp"],
    collectionIds: opts.collectionIds,
    capabilities: opts.capabilities,
  });
  const channel = await attachServiceChannel(svc.id, grant.id, opts.slug, "direct_mcp");
  return { grant, channel };
}

describe("runtime-surface parity with the template generation", () => {
  it("a collection-less dataportal channel serves every tool the dataportal template serves", async () => {
    // The template side — the pre-consolidation source of truth for the
    // dataportal activity (unpinned: no publisher org number).
    const server = await createMcpServerFromTemplate({
      slug: "portal-mall",
      name: "Portal",
      templateId: "dataportal",
      parameterValues: {},
      auth: { mode: "api_key" },
    });
    const templateBearer = await mintApiKeyForServer(server.id);
    const templateTools = await listTools(httpServer.endpoint(server.slug), templateBearer);

    // The runtime side — the openData preset's shape: dataportal capability,
    // zero collections. Before the parity fix this surface served nothing.
    const { grant, channel } = await publishChannel({
      slug: "oppna-data",
      collectionIds: [],
      capabilities: ["dataportal"],
    });
    const runtimeTools = await listTools(
      httpServer.runtimeEndpoint(channel.channelRef),
      grant.cleartext,
    );

    // Wire-level parity: everything the template serves, the channel serves.
    for (const name of templateTools) {
      expect(runtimeTools, `template tool "${name}" missing on the runtime surface`).toContain(
        name,
      );
    }
    expect(runtimeTools).toContain("search_dataportal");
    expect(runtimeTools).toContain("get_dataportal_dataset");
    expect(runtimeTools).toContain("find_dataportal_organisations");
  });

  it("every channel serves get_chat_grounding, built from instance settings", async () => {
    const col = await makeCollection("kb");
    const { grant, channel } = await publishChannel({
      slug: "kunskaps-tjanst",
      collectionIds: [col.id],
      capabilities: ["knowledge"],
    });
    const url = httpServer.runtimeEndpoint(channel.channelRef);
    const tools = await listTools(url, grant.cleartext);
    expect(tools).toContain("get_chat_grounding");

    // And it answers — the def carries instance-settings values, not template
    // parameters, so a bare deployment must still produce a dated response.
    const init = await rpc(url, grant.cleartext, INITIALIZE);
    const call = await rpc(
      url,
      grant.cleartext,
      { method: "tools/call", params: { name: "get_chat_grounding", arguments: {} } },
      init.sessionId!,
    );
    expect(call.status).toBe(200);
    expect((call.body.result as { isError?: boolean }).isError).not.toBe(true);
  });

  it("the capability ceiling still gates the dataportal trio off other channels", async () => {
    const col = await makeCollection("kb");
    const { grant, channel } = await publishChannel({
      slug: "bara-kunskap",
      collectionIds: [col.id],
      capabilities: ["knowledge"],
    });
    const tools = await listTools(httpServer.runtimeEndpoint(channel.channelRef), grant.cleartext);
    expect(tools).toContain("search_knowledge");
    expect(tools).not.toContain("search_dataportal");
    expect(tools).not.toContain("get_dataportal_dataset");
    expect(tools).not.toContain("find_dataportal_organisations");
  });

  it("a collection-less channel keeps the always-on primitives", async () => {
    const { grant, channel } = await publishChannel({
      slug: "utan-korpus",
      collectionIds: [],
      capabilities: ["dataportal"],
    });
    const tools = await listTools(httpServer.runtimeEndpoint(channel.channelRef), grant.cleartext);
    expect(tools).toContain("ask_user");
    expect(tools).toContain("get_chat_grounding");
    // No corpus, no retrieval — absence is the correct degradation.
    expect(tools).not.toContain("search_knowledge");
  });
});
