/**
 * End-to-end coverage of the tri-state scope-resolution matrix on the
 * `/mcp/{slug}` route. Three rows, one deployment default:
 *   - required_scopes=NULL, default="mcp:basic", token has it → 200
 *   - required_scopes=NULL, default="mcp:basic", token missing → 403
 *   - required_scopes=["mcp:admin"], default="mcp:basic", token has only
 *     "mcp:basic" → 403 (override replaces, never merges)
 *   - required_scopes=[], default="mcp:basic", token has no scope → 200
 *
 * Plus: the 403 response carries `WWW-Authenticate: Bearer
 * error="insufficient_scope", scope="..."` with the missing scopes.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { POST as mcpRoutePost } from "@/app/mcp/[slug]/route";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { closeQueueConnections } from "@/lib/queue/queues";
import { _resetDiscoveryCache } from "@/lib/auth/oauth/discovery";
import { _resetConfigCache } from "@/lib/config";
import { startMockIdp, type MockIdp } from "../helpers/mock-idp";
import "@/mcp-templates";

const BASE_URL = "http://localhost:3001";

let idp: MockIdp;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  _resetDiscoveryCache();
  idp = await startMockIdp();
  process.env.OAUTH_ISSUER = idp.issuer;
  process.env.OAUTH_DEFAULT_SCOPES = "mcp:basic";
  process.env.PUBLIC_BASE_URL = BASE_URL;
  _resetConfigCache();
  await db.execute(sql`TRUNCATE mcp_server RESTART IDENTITY CASCADE`);
});

afterEach(async () => {
  await idp.close();
  delete process.env.OAUTH_ISSUER;
  delete process.env.OAUTH_DEFAULT_SCOPES;
  _resetConfigCache();
});

async function createServer(slug: string, requiredScopes: string[] | null) {
  return createMcpServerFromTemplate({
    slug,
    name: `Scope gate ${slug}`,
    templateId: "grounding",
    parameterValues: {
      organization_name: "Test",
      language: "en",
      timezone: "UTC",
      extra_context: "",
    },
    auth: { mode: "oauth", requiredScopes },
  });
}

function callRequest(slug: string, bearer: string): Request {
  return new Request(`${BASE_URL}/mcp/${slug}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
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

describe("oauth scope gate resolution matrix", () => {
  it("NULL row inherits default — token with default scope → 200", async () => {
    const server = await createServer("inherit-with-scope", null);
    const token = await idp.signToken({
      sub: "user-1",
      audience: `${BASE_URL}/mcp/${server.slug}`,
      scope: "mcp:basic",
    });
    const res = await mcpRoutePost(callRequest(server.slug, token), {
      params: Promise.resolve({ slug: server.slug }),
    });
    expect(res.status).toBe(200);
  });

  it("NULL row inherits default — token missing the default → 403 with the missing scope listed", async () => {
    const server = await createServer("inherit-missing-scope", null);
    const token = await idp.signToken({
      sub: "user-1",
      audience: `${BASE_URL}/mcp/${server.slug}`,
      // no `scope` claim
    });
    const res = await mcpRoutePost(callRequest(server.slug, token), {
      params: Promise.resolve({ slug: server.slug }),
    });
    expect(res.status).toBe(403);
    const wwwAuth = res.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain(`error="insufficient_scope"`);
    expect(wwwAuth).toContain(`scope="mcp:basic"`);
  });

  it("explicit override REPLACES default (not additive) — basic-only token → 403", async () => {
    const server = await createServer("override-replace", ["mcp:admin"]);
    const token = await idp.signToken({
      sub: "user-1",
      audience: `${BASE_URL}/mcp/${server.slug}`,
      scope: "mcp:basic", // missing mcp:admin
    });
    const res = await mcpRoutePost(callRequest(server.slug, token), {
      params: Promise.resolve({ slug: server.slug }),
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate") ?? "").toContain(`scope="mcp:admin"`);
  });

  it("explicit empty array overrides to `no scope check` — token without any scope → 200", async () => {
    const server = await createServer("open-override", []);
    const token = await idp.signToken({
      sub: "user-1",
      audience: `${BASE_URL}/mcp/${server.slug}`,
    });
    const res = await mcpRoutePost(callRequest(server.slug, token), {
      params: Promise.resolve({ slug: server.slug }),
    });
    expect(res.status).toBe(200);
  });
});
