/**
 * `/mcp/runtime/{channelRef}` over real streamable HTTP — a published service
 * channel's derived endpoint.
 *
 * Covers the contract in docs/runtime-endpoint.md:
 *   - the happy path (initialize → tools/list → tools/call) with the channel's
 *     own bearer, over the actual route handler on a loopback socket;
 *   - the tightening: a VALID grant that belongs to another channel is rejected
 *     with the same `invalid_token` shape an unknown ref gets, so the endpoint
 *     is no oracle;
 *   - `?tools=discovery` works (the derived surface has no template, so its
 *     exposure comes entirely from the URL);
 *   - the REST/OpenAPI projection serves a runtime `basePath` and executes;
 *   - `service_channel.id` is the surface identity in audit and in the tool
 *     context (the value that keys file storage);
 *   - a session minted on one surface cannot be replayed against another;
 *   - `runtime` is refused as a configured endpoint slug.
 *
 * The enterprise_oauth arm lives in enterprise-oauth-e2e.test.ts, which drives
 * the same route through the embedded AS.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, desc, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { apiKey, auditLog, uploadedFile } from "@/lib/db/schema";
import { createApiKey } from "@/lib/auth/api-keys";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { provisionMcpFromTemplate } from "@/lib/mcp/provisioning";
import { attachServiceChannel, createService } from "@/lib/services/store";
import { closeQueueConnections } from "@/lib/queue/queues";
import { POST as tokenEndpoint } from "@/app/api/oauth/token/route";
import { _resetSigningKeyCache } from "@/lib/auth/as/keys";
import { _resetDiscoveryCache } from "@/lib/auth/oauth/discovery";
import { _resetConfigCache } from "@/lib/config";
import { runtimeEndpointFor } from "@/lib/runtime/urls";
import { performMcpUpload } from "@/lib/files/mcp-upload";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { parseFileRef } from "@/lib/mcp/tools/session-files/file-ref";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startMcpRouteServer, type McpRouteServer } from "../helpers/mcp-route-server";
import { mintApiKeyForServer } from "../helpers/api-key";
import { startMockIdp, type MockIdp } from "../helpers/mock-idp";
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
    sql`TRUNCATE uploaded_file, service, service_channel, service_collection, mcp_server, api_key, api_key_collection, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function makeCollection(slug: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `Runtime ${slug}`,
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

/** A published service with one api_key channel over `collectionIds`. */
async function publishChannel(opts: {
  slug: string;
  collectionIds: string[];
  capabilities?: Parameters<typeof createApiKey>[0]["capabilities"];
  credentialMode?: "api_key" | "none";
}) {
  const svc = await createService({ slug: opts.slug, name: opts.slug });
  const grant = await createApiKey({
    name: `${opts.slug} channel`,
    surfaces: ["mcp"],
    collectionIds: opts.collectionIds,
    ...(opts.capabilities ? { capabilities: opts.capabilities } : {}),
  });
  const channel = await attachServiceChannel(svc.id, grant.id, opts.slug, "direct_mcp", {
    ...(opts.credentialMode ? { credentialMode: opts.credentialMode } : {}),
  });
  return { service: svc, grant, channel };
}

/** Loopback fixture serving a single text file — the "signed host URL" stand-in. */
async function startTextFileServer(
  text: string,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    if (req.url === "/file.txt") {
      const body = Buffer.from(text, "utf8");
      res.writeHead(200, { "Content-Type": "text/plain", "Content-Length": String(body.length) });
      res.end(body);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

/** Poll until the upload pipeline has inserted a file row for the surface. */
async function waitForUploadedFileRow(mcpServerId: string, timeoutMs = 15_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const [row] = await db
      .select({ id: uploadedFile.id })
      .from(uploadedFile)
      .where(eq(uploadedFile.mcpServerId, mcpServerId))
      .limit(1);
    if (row) return row.id;
    if (Date.now() > deadline) throw new Error("uploaded_file row never appeared");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

type JsonRpcCall = { method: string; params?: Record<string, unknown> };

/** One JSON-RPC POST against a runtime endpoint. Returns status, body, and session id. */
async function rpc(
  url: string,
  bearer: string | null,
  call: JsonRpcCall,
  sessionId?: string,
): Promise<{ status: number; body: Record<string, unknown>; sessionId: string | null }> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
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
    clientInfo: { name: "runtime-test", version: "1.0.0" },
  },
};

/** Initialize and return the minted session id. */
async function openSession(url: string, bearer: string): Promise<string> {
  const init = await rpc(url, bearer, INITIALIZE);
  expect(init.status).toBe(200);
  expect(init.sessionId).toBeTruthy();
  return init.sessionId!;
}

function toolNames(body: Record<string, unknown>): string[] {
  const result = body.result as { tools?: { name: string }[] } | undefined;
  return (result?.tools ?? []).map((t) => t.name).sort();
}

describe("the runtime endpoint serves a published channel", () => {
  it("initialize → tools/list → tools/call with the channel's own bearer", async () => {
    const col = await makeCollection("kb");
    const { grant, channel } = await publishChannel({ slug: "tjanst", collectionIds: [col.id] });
    const url = httpServer.runtimeEndpoint(channel.channelRef);

    const sid = await openSession(url, grant.cleartext);

    const list = await rpc(url, grant.cleartext, { method: "tools/list" }, sid);
    expect(list.status).toBe(200);
    const names = toolNames(list.body);
    expect(names).toContain("search_knowledge");
    expect(names).toContain("what_i_can_help_with");

    const call = await rpc(
      url,
      grant.cleartext,
      { method: "tools/call", params: { name: "what_i_can_help_with", arguments: {} } },
      sid,
    );
    expect(call.status).toBe(200);
    expect((call.body.result as { isError?: boolean }).isError).not.toBe(true);
  });

  it("rejects a VALID bearer that belongs to another channel, indistinguishably from an unknown ref", async () => {
    const col = await makeCollection("kb");
    const mine = await publishChannel({ slug: "min-tjanst", collectionIds: [col.id] });
    const other = await publishChannel({ slug: "annan-tjanst", collectionIds: [col.id] });

    const wrongGrant = await rpc(
      httpServer.runtimeEndpoint(mine.channel.channelRef),
      other.grant.cleartext,
      INITIALIZE,
    );
    const unknownRef = await rpc(
      httpServer.runtimeEndpoint("aaaaaaaaaaaaaaaa"),
      other.grant.cleartext,
      INITIALIZE,
    );
    const garbage = await rpc(
      httpServer.runtimeEndpoint(mine.channel.channelRef),
      "ladan_not-a-real-token",
      INITIALIZE,
    );

    expect(wrongGrant.status).toBe(401);
    expect(wrongGrant.body).toEqual(unknownRef.body);
    expect(wrongGrant.body).toEqual(garbage.body);
    expect(wrongGrant.status).toBe(unknownRef.status);
  });

  it("requires a bearer at all", async () => {
    const col = await makeCollection("kb");
    const { channel } = await publishChannel({ slug: "tjanst", collectionIds: [col.id] });
    const res = await fetch(httpServer.runtimeEndpoint(channel.channelRef), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...INITIALIZE }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
  });

  it("clamps the surface to the channel grant's ceiling", async () => {
    const inScope = await makeCollection("innanfor");
    await makeCollection("utanfor");
    const { grant, channel } = await publishChannel({
      slug: "smal-tjanst",
      collectionIds: [inScope.id],
      capabilities: ["knowledge"],
    });
    const url = httpServer.runtimeEndpoint(channel.channelRef);
    const sid = await openSession(url, grant.cleartext);

    const names = toolNames((await rpc(url, grant.cleartext, { method: "tools/list" }, sid)).body);
    // `knowledge` alone: the retrieval cluster is there, the dataset cluster
    // (the `tabular` bundle) is not.
    expect(names).toContain("search_knowledge");
    expect(names).not.toContain("query_dataset");
  });

  it("honors ?tools=discovery even though the surface has no template", async () => {
    const col = await makeCollection("kb");
    const { grant, channel } = await publishChannel({ slug: "tjanst", collectionIds: [col.id] });
    const url = `${httpServer.runtimeEndpoint(channel.channelRef)}?tools=discovery`;

    const sid = await openSession(url, grant.cleartext);
    const names = toolNames((await rpc(url, grant.cleartext, { method: "tools/list" }, sid)).body);
    // Discovery mode hides the members behind the meta-tools; with no template
    // there are no pins, so ONLY the meta-tools are on the wire.
    expect(names).toContain("search_tools");
    expect(names).toContain("load_tools");
    expect(names).not.toContain("search_knowledge");

    // …and loading one puts it on the wire for this session.
    const loaded = await rpc(
      url,
      grant.cleartext,
      {
        method: "tools/call",
        params: { name: "load_tools", arguments: { names: ["search_knowledge"] } },
      },
      sid,
    );
    expect((loaded.body.result as { isError?: boolean }).isError).not.toBe(true);
    const after = toolNames((await rpc(url, grant.cleartext, { method: "tools/list" }, sid)).body);
    expect(after).toContain("search_knowledge");
  });

  it("rejects an invalid ?tools= value with 400 rather than falling back", async () => {
    const col = await makeCollection("kb");
    const { grant, channel } = await publishChannel({ slug: "tjanst", collectionIds: [col.id] });
    const res = await rpc(
      `${httpServer.runtimeEndpoint(channel.channelRef)}?tools=nonsense`,
      grant.cleartext,
      INITIALIZE,
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_tools_param");
  });
});

describe("a public (none) channel serves anonymously", () => {
  it("initialize → tools/list → tools/call with no credential at all", async () => {
    const col = await makeCollection("oppen");
    const { channel } = await publishChannel({
      slug: "oppen-tjanst",
      collectionIds: [col.id],
      capabilities: ["knowledge"],
      credentialMode: "none",
    });
    const url = httpServer.runtimeEndpoint(channel.channelRef);

    const init = await rpc(url, null, INITIALIZE);
    expect(init.status).toBe(200);
    const sid = init.sessionId!;
    const names = toolNames((await rpc(url, null, { method: "tools/list" }, sid)).body);
    expect(names).toContain("search_knowledge");

    const call = await rpc(
      url,
      null,
      { method: "tools/call", params: { name: "what_i_can_help_with", arguments: {} } },
      sid,
    );
    expect(call.status).toBe(200);
    expect((call.body.result as { isError?: boolean }).isError).not.toBe(true);
  });

  it("ignores a presented bearer instead of validating it — no token oracle", async () => {
    const col = await makeCollection("oppen");
    const { channel } = await publishChannel({
      slug: "oppen-tjanst",
      collectionIds: [col.id],
      credentialMode: "none",
    });
    const url = httpServer.runtimeEndpoint(channel.channelRef);
    // Garbage bearer and no bearer behave identically: both serve.
    const garbage = await rpc(url, "ladan_definitely-not-a-token", INITIALIZE);
    expect(garbage.status).toBe(200);
  });

  it("revoking the enforcement grant is the kill switch", async () => {
    const col = await makeCollection("oppen");
    const { grant, channel } = await publishChannel({
      slug: "oppen-tjanst",
      collectionIds: [col.id],
      credentialMode: "none",
    });
    await db.update(apiKey).set({ revokedAt: new Date() }).where(eq(apiKey.id, grant.id));
    const res = await rpc(httpServer.runtimeEndpoint(channel.channelRef), null, INITIALIZE);
    expect(res.status).toBe(401);
  });

  it("projects over REST/OpenAPI without auth, stateless-only", async () => {
    const col = await makeCollection("oppen");
    const { channel } = await publishChannel({
      slug: "oppen-tjanst",
      collectionIds: [col.id],
      capabilities: ["knowledge"],
      credentialMode: "none",
    });
    const spec = await fetch(`${httpServer.runtimeEndpoint(channel.channelRef)}/openapi.json`);
    expect(spec.status).toBe(200);
    const doc = (await spec.json()) as { paths?: Record<string, unknown> };
    expect(Object.keys(doc.paths ?? {}).some((p) => p.includes("search_knowledge"))).toBe(true);
  });
});

describe("the runtime endpoint's REST/OpenAPI projection", () => {
  it("serves a spec whose servers[0].url is the runtime endpoint", async () => {
    const col = await makeCollection("kb");
    const { grant, channel } = await publishChannel({ slug: "tjanst", collectionIds: [col.id] });

    const res = await fetch(`${httpServer.runtimeEndpoint(channel.channelRef)}/openapi.json`, {
      headers: { authorization: `Bearer ${grant.cleartext}` },
    });
    expect(res.status).toBe(200);
    const spec = (await res.json()) as {
      servers: { url: string }[];
      paths: Record<string, unknown>;
    };
    expect(spec.servers[0]!.url).toContain(`/mcp/runtime/${channel.channelRef}`);
    expect(Object.keys(spec.paths)).toContain("/tools/search_knowledge");
  });

  it("executes a tool over POST /tools/{name}", async () => {
    const col = await makeCollection("kb");
    const { grant, channel } = await publishChannel({ slug: "tjanst", collectionIds: [col.id] });

    const res = await fetch(
      `${httpServer.runtimeEndpoint(channel.channelRef)}/tools/what_i_can_help_with`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${grant.cleartext}`,
          "content-type": "application/json",
        },
        body: "{}",
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/markdown");
  });

  it("401s the projection for a bearer belonging to another channel", async () => {
    const col = await makeCollection("kb");
    const mine = await publishChannel({ slug: "min-tjanst", collectionIds: [col.id] });
    const other = await publishChannel({ slug: "annan-tjanst", collectionIds: [col.id] });

    const res = await fetch(`${httpServer.runtimeEndpoint(mine.channel.channelRef)}/openapi.json`, {
      headers: { authorization: `Bearer ${other.grant.cleartext}` },
    });
    expect(res.status).toBe(401);
  });
});

describe("the channel is the surface identity", () => {
  it("audits tool calls against service_channel, carrying the channel id everywhere", async () => {
    const col = await makeCollection("kb");
    const { grant, channel, service } = await publishChannel({
      slug: "tjanst",
      collectionIds: [col.id],
    });
    const url = httpServer.runtimeEndpoint(channel.channelRef);
    const sid = await openSession(url, grant.cleartext);
    await rpc(
      url,
      grant.cleartext,
      { method: "tools/call", params: { name: "what_i_can_help_with", arguments: {} } },
      sid,
    );

    const [row] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "mcp.tool.call"), eq(auditLog.targetId, channel.id)))
      .orderBy(desc(auditLog.seq))
      .limit(1);
    expect(row).toBeTruthy();
    expect(row!.targetType).toBe("service_channel");
    expect(row!.actorRef).toBe(grant.id);
    const params = row!.params as {
      channelRef?: string;
      serviceSlug?: string;
      mcpServerId?: string;
    };
    expect(params.channelRef).toBe(channel.channelRef);
    expect(params.serviceSlug).toBe(service.slug);
    // `mcpServerId` is what `ToolContext.mcpServerId` carried — the value that
    // keys `mcp/{surfaceId}/{sessionId}/…` file storage and usage attribution.
    // On this surface it must be the CHANNEL, not an all-zeros sentinel.
    expect(params.mcpServerId).toBe(channel.id);
  });

  it("404s a session minted on a configured endpoint and replayed at a channel", async () => {
    const col = await makeCollection("kb");
    const { grant, channel } = await publishChannel({ slug: "tjanst", collectionIds: [col.id] });
    const server = await createMcpServerFromTemplate({
      slug: "kunskap",
      name: "Kunskap",
      templateId: "knowledge",
      parameterValues: { collections: [col.slug] },
      auth: { mode: "api_key" },
    });
    // The SAME grant on both surfaces: the session-map key is
    // `apiKeyId ‖ exposure ‖ sessionId`, so only the surface-ownership check
    // stands between them.
    const slugSid = await openSession(httpServer.endpoint(server.slug), grant.cleartext);

    const replay = await rpc(
      httpServer.runtimeEndpoint(channel.channelRef),
      grant.cleartext,
      { method: "tools/list" },
      slugSid,
    );
    expect(replay.status).toBe(404);
  });

  it("keeps the configured-endpoint family working alongside", async () => {
    const col = await makeCollection("kb");
    const server = await createMcpServerFromTemplate({
      slug: "kunskap",
      name: "Kunskap",
      templateId: "knowledge",
      parameterValues: { collections: [col.slug] },
      auth: { mode: "api_key" },
    });
    const bearer = await mintApiKeyForServer(server.id);
    const url = httpServer.endpoint(server.slug);
    const sid = await openSession(url, bearer);
    expect(toolNames((await rpc(url, bearer, { method: "tools/list" }, sid)).body)).toContain(
      "search_knowledge",
    );
  });

  it("refuses `runtime` as a configured endpoint slug", async () => {
    await expect(
      provisionMcpFromTemplate({
        slug: "runtime",
        name: "Shadow",
        templateId: "grounding",
        parameterValues: {
          organization_name: "Test",
          language: "en",
          timezone: "UTC",
          extra_context: "",
        },
        auth: { mode: "api_key" },
      }),
    ).rejects.toThrow(/reserved/);
  });
});

describe("an enterprise_oauth channel takes per-user tokens from the embedded AS", () => {
  const BASE_URL = "http://localhost:3001";
  const CLIENT_ID = "requesting-app";
  let idp: MockIdp;
  let ipCounter = 0;

  beforeEach(async () => {
    _resetDiscoveryCache();
    _resetSigningKeyCache();
    idp = await startMockIdp();
    process.env.PUBLIC_BASE_URL = BASE_URL;
    process.env.IDJAG_TRUSTED_ISSUER = idp.issuer;
    process.env.OAUTH_DEFAULT_SCOPES = "";
    delete process.env.OAUTH_ISSUER;
    delete process.env.OAUTH_AUDIENCE;
    _resetConfigCache();
  });

  afterEach(async () => {
    await idp.close();
    delete process.env.IDJAG_TRUSTED_ISSUER;
    delete process.env.OAUTH_DEFAULT_SCOPES;
    _resetConfigCache();
  });

  /** A published channel whose callers authenticate with per-user SSO tokens. */
  async function publishSsoChannel(slug: string, collectionIds: string[]) {
    const svc = await createService({ slug, name: slug });
    const grant = await createApiKey({ name: `${slug} sso`, surfaces: ["mcp"], collectionIds });
    const channel = await attachServiceChannel(svc.id, grant.id, slug, "managed_integration", {
      credentialMode: "enterprise_oauth",
    });
    return { grant, channel };
  }

  /** Exchange an ID-JAG for an access token bound to `resource`. */
  async function mintToken(resource: string): Promise<Response> {
    const assertion = await idp.signIdJag({
      sub: "anna@example.test",
      audience: BASE_URL,
      clientId: CLIENT_ID,
      resource,
      email: "anna@example.test",
      name: "Anna Andersson",
    });
    ipCounter += 1;
    return tokenEndpoint(
      new Request(`${BASE_URL}/api/oauth/token`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-forwarded-for": `10.99.0.${(ipCounter % 250) + 1}`,
        },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion,
          client_id: CLIENT_ID,
        }).toString(),
      }),
    );
  }

  it("mints against the channel URL and serves the tool call with the verified identity", async () => {
    const col = await makeCollection("kb");
    const { channel } = await publishSsoChannel("sso-tjanst", [col.id]);

    const res = await mintToken(runtimeEndpointFor(channel.channelRef));
    expect(res.status).toBe(200);
    const { access_token: token } = (await res.json()) as { access_token: string };

    // OAuth surfaces take the stateless reconstitute path — no initialize
    // handshake, every call rebuilds with this request's caller identity.
    const url = httpServer.runtimeEndpoint(channel.channelRef);
    const call = await rpc(url, token, {
      method: "tools/call",
      params: { name: "what_i_can_help_with", arguments: {} },
    });
    expect(call.status).toBe(200);
    expect((call.body.result as { isError?: boolean }).isError).not.toBe(true);
  });

  it("rejects a token minted for a DIFFERENT channel (audience restriction)", async () => {
    const col = await makeCollection("kb");
    const a = await publishSsoChannel("sso-a", [col.id]);
    const b = await publishSsoChannel("sso-b", [col.id]);

    const res = await mintToken(runtimeEndpointFor(a.channel.channelRef));
    const { access_token: tokenForA } = (await res.json()) as { access_token: string };

    const call = await rpc(httpServer.runtimeEndpoint(b.channel.channelRef), tokenForA, {
      method: "tools/call",
      params: { name: "what_i_can_help_with", arguments: {} },
    });
    expect(call.status).toBe(401);
  });

  it("refuses to mint for a resource that is no SSO surface on this deployment", async () => {
    const col = await makeCollection("kb");
    // An api_key channel is a real runtime URL, but not an SSO resource.
    const { channel } = await publishChannel({ slug: "bearer-tjanst", collectionIds: [col.id] });
    const res = await mintToken(runtimeEndpointFor(channel.channelRef));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("invalid_grant");
  });

  it("points 401s at the channel's own protected-resource metadata document", async () => {
    const col = await makeCollection("kb");
    const { channel } = await publishSsoChannel("sso-tjanst", [col.id]);
    const res = await fetch(httpServer.runtimeEndpoint(channel.channelRef), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...INITIALIZE }),
    });
    expect(res.status).toBe(401);
    const wwwAuth = res.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain(
      `resource_metadata="${BASE_URL}/.well-known/oauth-protected-resource/mcp/runtime/${channel.channelRef}"`,
    );
    // …and never the configured-endpoint path, which would 404.
    expect(wwwAuth).not.toContain(`oauth-protected-resource/mcp/sso-tjanst`);
  });

  it("404s the REST projection — a per-user surface is not reachable with a static bearer", async () => {
    const col = await makeCollection("kb");
    const { grant, channel } = await publishSsoChannel("sso-tjanst", [col.id]);
    const res = await fetch(`${httpServer.runtimeEndpoint(channel.channelRef)}/openapi.json`, {
      headers: { authorization: `Bearer ${grant.cleartext}` },
    });
    expect(res.status).toBe(404);
  });
});

describe("runtime channel file intake (uploaded_file soft server ref)", () => {
  it("performMcpUpload keyed by the service_channel id lands scoped to the channel", async () => {
    // The runtime surface has NO mcp_server row: its slug is the SERVICE slug
    // and its scoping id is the service_channel id. The upload pipeline must
    // resolve that identity (pre-fix it looked mcp_server up by slug and
    // 404'd every runtime-channel ingest_urls call — the Eneo report).
    const col = await makeCollection("kb");
    const { service, channel } = await publishChannel({
      slug: "fil-tjanst",
      collectionIds: [col.id],
    });

    const file = new File(["runtime ingest fixture"], "runtime-doc.txt", { type: "text/plain" });
    const result = await performMcpUpload(
      { id: channel.id, slug: service.slug },
      "session-runtime",
      file,
    );
    expect(result.file_id).toContain("runtime-doc.txt");
    expect(result.expires_at).not.toBeNull();

    const { uuid } = parseFileRef(result.file_id);
    const [row] = await db
      .select({
        mcpServerId: uploadedFile.mcpServerId,
        embeddingModelId: uploadedFile.embeddingModelId,
        mcpSessionId: uploadedFile.mcpSessionId,
      })
      .from(uploadedFile)
      .where(eq(uploadedFile.id, uuid));
    expect(row).toBeDefined();
    // Scoped to the channel id — the same key the session file tools authorize on.
    expect(row!.mcpServerId).toBe(channel.id);
    // Runtime intake mirrors runtimeToolDefs: the deployment-default embedding model.
    expect(row!.embeddingModelId).not.toBeNull();
    expect(row!.mcpSessionId).toBe("session-runtime");
  });

  it("ingest_urls over the wire returns a composite file_id and scopes the row to the channel", async () => {
    // The Eneo repro end-to-end: a host hands the model a plain-http download
    // URL for an attached file, the model calls ingest_urls on the runtime
    // endpoint. Drives the REAL route handler over HTTP, so the whole chain is
    // covered — ctx.mcpServerId = service_channel.id threading through the
    // tool into the upload pipeline (pre-fix: "MCP server <slug> not found").
    const col = await makeCollection("kb");
    const { grant, channel } = await publishChannel({
      slug: "fil-tjanst-http",
      collectionIds: [col.id],
    });
    const url = httpServer.runtimeEndpoint(channel.channelRef);
    const sid = await openSession(url, grant.cleartext);

    const fixture = await startTextFileServer("Runtime ingest over the wire.\n");
    try {
      const callPromise = rpc(
        url,
        grant.cleartext,
        {
          method: "tools/call",
          params: { name: "ingest_urls", arguments: { urls: [`${fixture.url}/file.txt`] } },
        },
        sid,
      );
      // No BullMQ worker runs in tests: once the tool has inserted the pending
      // row, drive the ingest ourselves so its real waitForFileReady poll
      // observes the ready flip.
      const pendingId = await waitForUploadedFileRow(channel.id);
      await processFileIngest(pendingId, {
        embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
      });

      const call = await callPromise;
      expect(call.status).toBe(200);
      const result = call.body.result as {
        isError?: boolean;
        content: Array<{ type: string; text?: string }>;
      };
      expect(result.isError).not.toBe(true);
      const payload = JSON.parse(result.content[0]!.text ?? "{}") as {
        files: Array<{ file_id: string; status: string }>;
      };
      expect(payload.files).toHaveLength(1);
      expect(payload.files[0]!.file_id).toMatch(/^file\.txt#[0-9a-f-]{36}$/);
      expect(payload.files[0]!.status).toBe("ready");

      const [row] = await db
        .select({ mcpServerId: uploadedFile.mcpServerId, status: uploadedFile.status })
        .from(uploadedFile)
        .where(eq(uploadedFile.id, parseFileRef(payload.files[0]!.file_id).uuid));
      expect(row!.mcpServerId).toBe(channel.id);
      expect(row!.status).toBe("ready");
    } finally {
      await fixture.close();
    }
  });

  it("an id that is neither a server nor a channel still 404s", async () => {
    const file = new File(["x"], "nope.txt", { type: "text/plain" });
    await expect(
      performMcpUpload(
        { id: "00000000-0000-0000-0000-000000000000", slug: "grant-chat" },
        "sess",
        file,
      ),
    ).rejects.toMatchObject({ status: 404 });
  });
});
