/**
 * End-to-end: oauth-mode MCP server hosting the grounding template.
 * A real JWT issued by the in-process mock IdP carries email + name +
 * scope and reaches the tool handler via `ctx.caller`. The rendered
 * markdown contains a "Användare som frågar / User asking" section.
 *
 * Also covers:
 *   - sub-only token → caller block omitted
 *   - missing Bearer → 401 + WWW-Authenticate
 *   - tampered token → 401 + invalid_token
 *
 * `tools/call` is driven over the real HTTP route (`POST /mcp/[slug]`)
 * via the Next route handler invoked with a constructed `Request`, the
 * same pattern audit-mcp-tool-call.test.ts uses.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { POST as mcpRoutePost } from "@/app/mcp/[slug]/route";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { closeQueueConnections } from "@/lib/queue/queues";
import { _resetDiscoveryCache } from "@/lib/auth/oauth/discovery";
import { _resetConfigCache } from "@/lib/config";
import { startMockIdp, type MockIdp } from "../helpers/mock-idp";
// Side-effect: register the bundled `grounding` template.
import "@/mcp-templates";

const BASE_URL = "http://localhost:3001";

let idp: MockIdp;

beforeAll(async () => {
  process.env.PUBLIC_BASE_URL = BASE_URL;
});

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  _resetDiscoveryCache();
  idp = await startMockIdp();
  process.env.OAUTH_ISSUER = idp.issuer;
  process.env.OAUTH_DEFAULT_SCOPES = "";
  _resetConfigCache();
  await db.execute(sql`TRUNCATE mcp_server RESTART IDENTITY CASCADE`);
});

afterEach(async () => {
  await idp.close();
  delete process.env.OAUTH_ISSUER;
  delete process.env.OAUTH_DEFAULT_SCOPES;
  _resetConfigCache();
});

async function setupGroundingServer(slug: string) {
  return createMcpServerFromTemplate({
    slug,
    name: "Grounding (oauth)",
    templateId: "grounding",
    parameterValues: {
      organization_name: "Sundsvalls kommun",
      language: "sv-SE",
      timezone: "Europe/Stockholm",
      extra_context: "",
    },
    auth: { mode: "oauth", requiredScopes: null },
  });
}

function callToolRequest(slug: string, bearer: string | null): Request {
  return new Request(`${BASE_URL}/mcp/${slug}`, {
    method: "POST",
    headers: {
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_chat_grounding", arguments: {} },
    }),
  });
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  // The streamable transport may return SSE-framed bytes; in that case
  // pluck the `data:` payload of the first event.
  if (text.startsWith("event:") || text.startsWith("data:")) {
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    if (!line) throw new Error(`no data line in SSE body: ${text}`);
    return JSON.parse(line.slice(5).trim());
  }
  return JSON.parse(text);
}

function extractMarkdown(payload: unknown): string {
  const p = payload as {
    result?: { content?: Array<{ type: string; text?: string }> };
  };
  const text = p.result?.content?.find((c) => c.type === "text")?.text;
  if (!text) throw new Error(`no text content in payload: ${JSON.stringify(payload)}`);
  return text;
}

describe("grounding tool over an oauth-mode MCP server", () => {
  it("surfaces the caller's name + email in the markdown when the JWT carries them", async () => {
    const server = await setupGroundingServer("grounding-oauth-happy");
    const audience = `${BASE_URL}/mcp/${server.slug}`;
    const token = await idp.signToken({
      sub: "alice-sub",
      audience,
      email: "alice@example.com",
      name: "Alice Andersson",
    });

    const res = await mcpRoutePost(callToolRequest(server.slug, token), {
      params: Promise.resolve({ slug: server.slug }),
    });
    expect(res.status).toBe(200);

    const payload = await readJson(res);
    const markdown = extractMarkdown(payload);
    expect(markdown).toContain("Användare som frågar");
    expect(markdown).toContain("Alice Andersson");
    expect(markdown).toContain("alice@example.com");
  });

  it("omits the caller block when the JWT carries only `sub`", async () => {
    const server = await setupGroundingServer("grounding-oauth-sub-only");
    const audience = `${BASE_URL}/mcp/${server.slug}`;
    const token = await idp.signToken({ sub: "service-principal-1", audience });

    const res = await mcpRoutePost(callToolRequest(server.slug, token), {
      params: Promise.resolve({ slug: server.slug }),
    });
    expect(res.status).toBe(200);

    const markdown = extractMarkdown(await readJson(res));
    expect(markdown).not.toContain("Användare som frågar");
    expect(markdown).not.toContain("User asking");
  });

  it("returns 401 + WWW-Authenticate when no Bearer is presented", async () => {
    const server = await setupGroundingServer("grounding-oauth-no-bearer");
    const res = await mcpRoutePost(callToolRequest(server.slug, null), {
      params: Promise.resolve({ slug: server.slug }),
    });
    expect(res.status).toBe(401);
    const wwwAuth = res.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toMatch(/^Bearer\b/);
    expect(wwwAuth).toContain(`resource="${BASE_URL}/mcp/${server.slug}"`);
    expect(wwwAuth).toContain(
      `resource_metadata="${BASE_URL}/.well-known/oauth-protected-resource/mcp/${server.slug}"`,
    );
  });

  it("returns 401 + error=invalid_token for a tampered JWT", async () => {
    const server = await setupGroundingServer("grounding-oauth-tampered");
    const audience = `${BASE_URL}/mcp/${server.slug}`;
    const token = await idp.signWithForeignKey({ sub: "spoof", audience });

    const res = await mcpRoutePost(callToolRequest(server.slug, token), {
      params: Promise.resolve({ slug: server.slug }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate") ?? "").toContain(`error="invalid_token"`);
  });
});
