/**
 * Full enterprise-managed-authorization loop:
 *   mock IdP mints an ID-JAG → `/api/oauth/token` exchanges it → the minted
 *   token calls `/mcp/{slug}` and the tool executes with the end-user's
 *   verified identity. Plus: roles-claim passthrough reaches the resolver's
 *   `CallerIdentity` (the ABAC input), a token minted for one slug is
 *   rejected on another (audience restriction), and the mint is audited.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { desc, eq, sql } from "drizzle-orm";

import { POST as tokenEndpoint } from "@/app/api/oauth/token/route";
import { POST as mcpRoutePost } from "@/app/mcp/[slug]/route";
import { _resetSigningKeyCache } from "@/lib/auth/as/keys";
import { _resetDiscoveryCache } from "@/lib/auth/oauth/discovery";
import { _resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { createMcpServerFromTemplate, resolveMcpServerForRequest } from "@/lib/mcp/mcp-servers";
import { closeQueueConnections } from "@/lib/queue/queues";
import { startMockIdp, type MockIdp } from "../helpers/mock-idp";
import "@/mcp-templates";

const BASE_URL = "http://localhost:3001";
const CLIENT_ID = "requesting-app";

let idp: MockIdp;
let ipCounter = 0;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  _resetDiscoveryCache();
  _resetSigningKeyCache();
  idp = await startMockIdp();
  process.env.PUBLIC_BASE_URL = BASE_URL;
  process.env.IDJAG_TRUSTED_ISSUER = idp.issuer;
  process.env.OAUTH_DEFAULT_SCOPES = "";
  process.env.OAUTH_ROLES_CLAIM = "roles";
  delete process.env.OAUTH_ISSUER;
  _resetConfigCache();
  await db.execute(sql`TRUNCATE mcp_server RESTART IDENTITY CASCADE`);
});

afterEach(async () => {
  await idp.close();
  delete process.env.IDJAG_TRUSTED_ISSUER;
  delete process.env.OAUTH_DEFAULT_SCOPES;
  delete process.env.OAUTH_ROLES_CLAIM;
  _resetConfigCache();
});

async function createEnterpriseServer(slug: string) {
  return createMcpServerFromTemplate({
    slug,
    name: `Enterprise e2e ${slug}`,
    templateId: "grounding",
    parameterValues: {
      organization_name: "Test",
      language: "en",
      timezone: "UTC",
      extra_context: "",
    },
    auth: { mode: "enterprise_oauth", requiredScopes: [] },
  });
}

async function mintToken(slug: string, extraClaims?: Record<string, unknown>): Promise<string> {
  const assertion = await idp.signIdJag({
    sub: "anna@example.test",
    audience: BASE_URL,
    clientId: CLIENT_ID,
    resource: `${BASE_URL}/mcp/${slug}`,
    email: "anna@example.test",
    name: "Anna Andersson",
    extraClaims,
  });
  ipCounter += 1;
  const res = await tokenEndpoint(
    new Request(`${BASE_URL}/api/oauth/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-forwarded-for": `10.98.0.${(ipCounter % 250) + 1}`,
      },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
        client_id: CLIENT_ID,
      }).toString(),
    }),
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { access_token: string }).access_token;
}

function toolCallRequest(slug: string, bearer: string): Request {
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

describe("enterprise oauth end-to-end", () => {
  it("ID-JAG → token endpoint → tool call succeeds with the verified end-user identity", async () => {
    const server = await createEnterpriseServer("e2e-loop");
    const token = await mintToken(server.slug);

    const res = await mcpRoutePost(toolCallRequest(server.slug, token), {
      params: Promise.resolve({ slug: server.slug }),
    });
    expect(res.status).toBe(200);

    // The resolver (what the route ran) sees the minted token as a verified
    // OAuth identity — sub/email from the ID-JAG, issuer = the embedded AS.
    const resolved = await resolveMcpServerForRequest(
      server.slug,
      toolCallRequest(server.slug, await mintToken(server.slug)),
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.authMode).toBe("enterprise_oauth");
    expect(resolved.identity?.sub).toBe("anna@example.test");
    expect(resolved.identity?.email).toBe("anna@example.test");
    expect(resolved.identity?.issuer).toBe(BASE_URL);
    expect(resolved.identity?.assurance).toBe("verified");
  });

  it("passes the roles claim through mint so ABAC narrowing sees it", async () => {
    const server = await createEnterpriseServer("e2e-roles");
    const token = await mintToken(server.slug, { roles: ["editor", "handläggare"] });

    const resolved = await resolveMcpServerForRequest(
      server.slug,
      toolCallRequest(server.slug, token),
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.identity?.roles).toEqual(["editor", "handläggare"]);
  });

  it("rejects a token minted for another slug (audience restriction)", async () => {
    const serverA = await createEnterpriseServer("e2e-slug-a");
    const serverB = await createEnterpriseServer("e2e-slug-b");
    const tokenForA = await mintToken(serverA.slug);

    const res = await mcpRoutePost(toolCallRequest(serverB.slug, tokenForA), {
      params: Promise.resolve({ slug: serverB.slug }),
    });
    expect(res.status).toBe(401);
    const wwwAuth = res.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain("Bearer");
  });

  it("audits every mint as oauth.token.issue with the end-user as actor", async () => {
    const server = await createEnterpriseServer("e2e-audit");
    await mintToken(server.slug);

    const [row] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "oauth.token.issue"))
      .orderBy(desc(auditLog.seq))
      .limit(1);
    expect(row).toBeDefined();
    expect(row!.actorKind).toBe("mcp-user");
    expect(row!.actorRef).toBe("anna@example.test");
    expect(row!.targetId).toBe(server.id);
    const params = row!.params as { clientId?: string; resource?: string };
    expect(params.clientId).toBe(CLIENT_ID);
    expect(params.resource).toBe(`${BASE_URL}/mcp/${server.slug}`);
  });
});
