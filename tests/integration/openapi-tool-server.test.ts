/**
 * OpenAPI tool-server projection — the REST surface OpenWebUI consumes.
 *
 * Exercises the real runtime route handlers
 * (`/mcp/runtime/{channelRef}/openapi.json` and
 * `/mcp/runtime/{channelRef}/tools/{toolName}`) by invoking the exported
 * `(Request) => Response` functions directly — same code path the wire takes,
 * minus the socket. Asserts:
 *   - the generated doc is OpenAPI 3.1 with one POST /tools/{name} per
 *     REST-safe tool, and curated-out tools (ask_user) are absent;
 *   - api_key channels gate the bearer + carry the bearer security scheme;
 *   - enterprise_oauth channels are not projected (404 on both routes);
 *   - a tool call returns the flattened Markdown body (text/markdown, no
 *     structuredContent/_meta envelope) and writes an `mcp.tool.call` audit row
 *     tagged with the openapi transport and the channel as target.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { closeQueueConnections } from "@/lib/queue/queues";
import { seedCollectionWithChannel, seedWorkbenchChannel } from "../helpers/seed-collection";

import { GET as openapiGet } from "@/app/mcp/runtime/[channelRef]/openapi.json/route";
import { POST as toolPost } from "@/app/mcp/runtime/[channelRef]/tools/[toolName]/route";
import "@/mcp-templates";

function getOpenApi(channelRef: string, headers: Record<string, string> = {}): Promise<Response> {
  const req = new Request(`http://localhost/mcp/runtime/${channelRef}/openapi.json`, {
    method: "GET",
    headers,
  });
  return openapiGet(req, { params: Promise.resolve({ channelRef }) });
}

function callTool(
  channelRef: string,
  toolName: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  const req = new Request(`http://localhost/mcp/runtime/${channelRef}/tools/${toolName}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return toolPost(req, { params: Promise.resolve({ channelRef, toolName }) });
}

/** Collection + published channel; returns the channelRef + the channel's bearer. */
async function knowledgeChannel(
  slug: string,
  credentialMode?: "api_key" | "enterprise_oauth" | "none",
) {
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
  const { channel, grant } = await seedCollectionWithChannel(
    { slug: `${slug}-col`, name: `Collection ${slug}`, embeddingModelId: model.id },
    { ...(credentialMode ? { credentialMode } : {}) },
  );
  return { channelRef: channel.channelRef, channelId: channel.id, bearer: grant.cleartext };
}

describe("OpenAPI tool-server projection", () => {
  beforeEach(async () => {
    await db.execute(
      sql`TRUNCATE mcp_server, service, service_channel, service_collection, collection, embedding_model, embedding_cache, provider_credential, api_key, api_key_collection, audit_log RESTART IDENTITY CASCADE`,
    );
  });
  afterAll(async () => {
    await closeQueueConnections();
  });

  it("emits a 3.1 doc with one path per REST-safe tool; curated-out tools are absent", async () => {
    const ch = await knowledgeChannel("kn-open", "none");

    const res = await getOpenApi(ch.channelRef);
    expect(res.status).toBe(200);
    const spec = (await res.json()) as {
      openapi: string;
      servers: Array<{ url: string }>;
      paths: Record<string, unknown>;
      components: { securitySchemes?: unknown };
      security?: unknown;
    };

    expect(spec.openapi).toBe("3.1.0");
    expect(spec.servers[0]!.url).toMatch(new RegExp(`/mcp/runtime/${ch.channelRef}$`));
    // search_knowledge projects; ask_user (elicitation) is filtered out.
    expect(spec.paths["/tools/search_knowledge"]).toBeDefined();
    expect(spec.paths["/tools/ask_user"]).toBeUndefined();
    // The search path is a POST whose body is the tool's JSON Schema.
    const op = (spec.paths["/tools/search_knowledge"] as { post: { requestBody: unknown } }).post;
    expect(op).toBeTruthy();
    // none-auth channel: no bearer scheme, no global security.
    expect(spec.components.securitySchemes).toBeUndefined();
    expect(spec.security).toBeUndefined();
  });

  it("requires the bearer + advertises bearer security for api_key channels", async () => {
    const ch = await knowledgeChannel("kn-key");

    // Missing bearer → 401.
    const unauthorized = await getOpenApi(ch.channelRef);
    expect(unauthorized.status).toBe(401);

    // With the channel's own bearer → 200 + bearerAuth security scheme.
    const ok = await getOpenApi(ch.channelRef, { authorization: `Bearer ${ch.bearer}` });
    expect(ok.status).toBe(200);
    const spec = (await ok.json()) as {
      components: { securitySchemes: { bearerAuth?: { scheme: string } } };
      security: Array<Record<string, unknown>>;
    };
    expect(spec.components.securitySchemes.bearerAuth?.scheme).toBe("bearer");
    expect(spec.security).toEqual([{ bearerAuth: [] }]);
  });

  it("does not project enterprise_oauth channels (404 on both routes)", async () => {
    const ch = await knowledgeChannel("kn-oauth", "enterprise_oauth");

    expect((await getOpenApi(ch.channelRef)).status).toBe(404);
    expect((await callTool(ch.channelRef, "search_knowledge", { query: "x" })).status).toBe(404);
  });

  it("runs a tool over REST and writes an mcp.tool.call audit row", async () => {
    // Collection-less public channel — get_chat_grounding is capability-exempt
    // and emitted on every runtime surface (built from the instance settings).
    const { channel } = await seedWorkbenchChannel("gr-open", { credentialMode: "none" });

    const res = await callTool(channel.channelRef, "get_chat_grounding", {});
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/markdown");
    // Flattened Markdown body — readable text, not a JSON envelope.
    const body = await res.text();
    expect(body.length).toBeGreaterThan(0);
    expect(body.trimStart().startsWith("{")).toBe(false);

    const rows = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "mcp.tool.call"), eq(auditLog.targetId, channel.id)));
    expect(rows.length).toBe(1);
    expect(rows[0]!.targetType).toBe("service_channel");
    expect(rows[0]!.toolName).toBe("get_chat_grounding");
    expect(rows[0]!.result).toBe("ok");
    expect((rows[0]!.params as { transport?: string }).transport).toBe("openapi");
  });

  it("404s an unknown / curated-out tool name", async () => {
    const ch = await knowledgeChannel("kn-unknown", "none");

    // ask_user exists on the MCP wire but is filtered out of the REST surface.
    expect((await callTool(ch.channelRef, "ask_user", {})).status).toBe(404);
    expect((await callTool(ch.channelRef, "does_not_exist", {})).status).toBe(404);
  });
});
