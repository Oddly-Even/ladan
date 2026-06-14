/**
 * OpenAPI tool-server projection — the REST surface OpenWebUI consumes.
 *
 * Exercises the real route handlers (`/mcp/{slug}/openapi.json` and
 * `/mcp/{slug}/tools/{toolName}`) by invoking the exported `(Request) =>
 * Response` functions directly — same code path the wire takes, minus the
 * socket. Asserts:
 *   - the generated doc is OpenAPI 3.1 with one POST /tools/{name} per
 *     REST-safe tool, and curated-out tools (ask_user) are absent;
 *   - api_key servers gate the bearer + carry the bearer security scheme;
 *   - oauth servers are not projected (404 on both routes);
 *   - a tool call returns the flattened Markdown body (text/markdown, no
 *     structuredContent/_meta envelope) and writes an `mcp.tool.call` audit row
 *     tagged with the openapi transport.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createMcpServerFromTemplate, type McpServerAuthInput } from "@/lib/mcp/mcp-servers";
import { mintApiKeyForServer } from "../helpers/api-key";
import { closeQueueConnections } from "@/lib/queue/queues";

import { GET as openapiGet } from "@/app/mcp/[slug]/openapi.json/route";
import { POST as toolPost } from "@/app/mcp/[slug]/tools/[toolName]/route";
import "@/mcp-templates";

function getOpenApi(slug: string, headers: Record<string, string> = {}): Promise<Response> {
  const req = new Request(`http://localhost/mcp/${slug}/openapi.json`, { method: "GET", headers });
  return openapiGet(req, { params: Promise.resolve({ slug }) });
}

function callTool(
  slug: string,
  toolName: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  const req = new Request(`http://localhost/mcp/${slug}/tools/${toolName}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return toolPost(req, { params: Promise.resolve({ slug, toolName }) });
}

async function knowledgeServer(
  slug: string,
  auth: McpServerAuthInput,
  extraParams: Record<string, unknown> = {},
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
  const collection = await createCollection({
    slug: `${slug}-col`,
    name: `Collection ${slug}`,
    embeddingModelId: model.id,
  });
  return createMcpServerFromTemplate({
    slug,
    name: `Knowledge ${slug}`,
    templateId: "knowledge",
    parameterValues: { collections: [collection.slug], ...extraParams },
    auth,
  });
}

function groundingServer(slug: string, auth: McpServerAuthInput) {
  return createMcpServerFromTemplate({
    slug,
    name: `Grounding ${slug}`,
    templateId: "grounding",
    parameterValues: { organization_name: "Test Org", language: "en-GB" },
    auth,
  });
}

describe("OpenAPI tool-server projection", () => {
  beforeEach(async () => {
    await db.execute(
      sql`TRUNCATE mcp_server, collection, embedding_model, embedding_cache, provider_credential, api_key, audit_log RESTART IDENTITY CASCADE`,
    );
  });
  afterAll(async () => {
    await closeQueueConnections();
  });

  it("emits a 3.1 doc with one path per REST-safe tool; curated-out tools are absent", async () => {
    const server = await knowledgeServer("kn-open", { mode: "none" }, { enable_ask_user: true });

    const res = await getOpenApi(server.slug);
    expect(res.status).toBe(200);
    const spec = (await res.json()) as {
      openapi: string;
      servers: Array<{ url: string }>;
      paths: Record<string, unknown>;
      components: { securitySchemes?: unknown };
      security?: unknown;
    };

    expect(spec.openapi).toBe("3.1.0");
    expect(spec.servers[0]!.url).toMatch(/\/mcp\/kn-open$/);
    // search_knowledge projects; ask_user (elicitation) is filtered out.
    expect(spec.paths["/tools/search_knowledge"]).toBeDefined();
    expect(spec.paths["/tools/ask_user"]).toBeUndefined();
    // The search path is a POST whose body is the tool's JSON Schema.
    const op = (spec.paths["/tools/search_knowledge"] as { post: { requestBody: unknown } }).post;
    expect(op).toBeTruthy();
    // none-auth server: no bearer scheme, no global security.
    expect(spec.components.securitySchemes).toBeUndefined();
    expect(spec.security).toBeUndefined();
  });

  it("requires the bearer + advertises bearer security for api_key servers", async () => {
    const server = await knowledgeServer("kn-key", { mode: "api_key" });
    const key = await mintApiKeyForServer(server.id);

    // Missing bearer → 401.
    const unauthorized = await getOpenApi(server.slug);
    expect(unauthorized.status).toBe(401);

    // With bearer → 200 + bearerAuth security scheme.
    const ok = await getOpenApi(server.slug, { authorization: `Bearer ${key}` });
    expect(ok.status).toBe(200);
    const spec = (await ok.json()) as {
      components: { securitySchemes: { bearerAuth?: { scheme: string } } };
      security: Array<Record<string, unknown>>;
    };
    expect(spec.components.securitySchemes.bearerAuth?.scheme).toBe("bearer");
    expect(spec.security).toEqual([{ bearerAuth: [] }]);
  });

  it("does not project oauth-mode servers (404 on both routes)", async () => {
    const server = await knowledgeServer("kn-oauth", { mode: "oauth" });

    expect((await getOpenApi(server.slug)).status).toBe(404);
    expect((await callTool(server.slug, "search_knowledge", { query: "x" })).status).toBe(404);
  });

  it("runs a tool over REST and writes an mcp.tool.call audit row", async () => {
    const server = await groundingServer("gr-open", { mode: "none" });

    const res = await callTool(server.slug, "get_chat_grounding", {});
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/markdown");
    // Flattened Markdown body — readable text, not a JSON envelope.
    const body = await res.text();
    expect(body.length).toBeGreaterThan(0);
    expect(body.trimStart().startsWith("{")).toBe(false);

    const rows = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "mcp.tool.call"), eq(auditLog.targetId, server.id)));
    expect(rows.length).toBe(1);
    expect(rows[0]!.toolName).toBe("get_chat_grounding");
    expect(rows[0]!.result).toBe("ok");
    expect((rows[0]!.params as { transport?: string }).transport).toBe("openapi");
  });

  it("404s an unknown / curated-out tool name", async () => {
    const server = await knowledgeServer("kn-unknown", { mode: "none" }, { enable_ask_user: true });

    // ask_user exists on the MCP wire but is filtered out of the REST surface.
    expect((await callTool(server.slug, "ask_user", {})).status).toBe(404);
    expect((await callTool(server.slug, "does_not_exist", {})).status).toBe(404);
  });
});
