/**
 * Full enterprise-managed-authorization loop, over a service channel:
 *   mock IdP mints an ID-JAG → `/api/oauth/token` exchanges it → the minted
 *   token calls `/mcp/runtime/{channelRef}` and the tool executes with the
 *   end-user's verified identity. Plus: roles-claim passthrough reaches the
 *   resolver's `CallerIdentity` (the ABAC input), and the mint is audited
 *   against the channel.
 *
 * An SSO channel is the only enterprise-managed surface now — the legacy
 * `enterprise_oauth` `mcp_server` rows were retired in migration 0156. The
 * audience-restriction case lives in runtime-channel-endpoint.test.ts, which
 * drives the same route over real HTTP.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { desc, eq, sql } from "drizzle-orm";

import { POST as tokenEndpoint } from "@/app/api/oauth/token/route";
import { POST as runtimeRoutePost } from "@/app/mcp/runtime/[channelRef]/route";
import { _resetSigningKeyCache } from "@/lib/auth/as/keys";
import { _resetDiscoveryCache } from "@/lib/auth/oauth/discovery";
import { _resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { resolveRuntimeChannelForRequest } from "@/lib/runtime/resolve";
import { runtimeEndpointFor } from "@/lib/runtime/urls";
import { createApiKey } from "@/lib/auth/api-keys";
import { attachServiceChannel, createService } from "@/lib/services/store";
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
  await db.execute(
    sql`TRUNCATE service, service_channel, service_collection, mcp_server, api_key RESTART IDENTITY CASCADE`,
  );
});

afterEach(async () => {
  await idp.close();
  delete process.env.IDJAG_TRUSTED_ISSUER;
  delete process.env.OAUTH_DEFAULT_SCOPES;
  delete process.env.OAUTH_ROLES_CLAIM;
  _resetConfigCache();
});

/** A published channel whose callers authenticate with per-user SSO tokens. */
async function createSsoChannel(slug: string) {
  const grant = await createApiKey({ name: `e2e ${slug}`, surfaces: ["mcp"] });
  const svc = await createService({ slug, name: `Enterprise e2e ${slug}` });
  const channel = await attachServiceChannel(svc.id, grant.id, slug, "managed_integration", {
    credentialMode: "enterprise_oauth",
  });
  return { ...channel, grantId: grant.id };
}

async function mintToken(
  channelRef: string,
  extraClaims?: Record<string, unknown>,
  scope?: string,
): Promise<string> {
  const assertion = await idp.signIdJag({
    sub: "anna@example.test",
    audience: BASE_URL,
    clientId: CLIENT_ID,
    resource: runtimeEndpointFor(channelRef),
    email: "anna@example.test",
    name: "Anna Andersson",
    ...(scope !== undefined ? { scope } : {}),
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

function toolCallRequest(channelRef: string, bearer: string): Request {
  return new Request(runtimeEndpointFor(channelRef), {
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
      params: { name: "what_i_can_help_with", arguments: {} },
    }),
  });
}

describe("enterprise oauth end-to-end", () => {
  it("ID-JAG → token endpoint → tool call succeeds with the verified end-user identity", async () => {
    const channel = await createSsoChannel("e2e-loop");
    const token = await mintToken(channel.channelRef);

    const res = await runtimeRoutePost(toolCallRequest(channel.channelRef, token), {
      params: Promise.resolve({ channelRef: channel.channelRef }),
    });
    expect(res.status).toBe(200);

    // The resolver (what the route ran) sees the minted token as a verified
    // OAuth identity — sub/email from the ID-JAG, issuer = the embedded AS.
    const resolved = await resolveRuntimeChannelForRequest(
      channel.channelRef,
      toolCallRequest(channel.channelRef, await mintToken(channel.channelRef)),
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
    const channel = await createSsoChannel("e2e-roles");
    const token = await mintToken(channel.channelRef, { roles: ["editor", "handläggare"] });

    const resolved = await resolveRuntimeChannelForRequest(
      channel.channelRef,
      toolCallRequest(channel.channelRef, token),
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.identity?.roles).toEqual(["editor", "handläggare"]);
  });

  it("audits every mint as oauth.token.issue against the channel", async () => {
    const channel = await createSsoChannel("e2e-audit");
    await mintToken(channel.channelRef);

    const [row] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "oauth.token.issue"))
      .orderBy(desc(auditLog.seq))
      .limit(1);
    expect(row).toBeDefined();
    expect(row!.actorKind).toBe("mcp-user");
    expect(row!.actorRef).toBe("anna@example.test");
    expect(row!.targetType).toBe("service_channel");
    expect(row!.targetId).toBe(channel.id);
    const params = row!.params as { clientId?: string; resource?: string };
    expect(params.clientId).toBe(CLIENT_ID);
    expect(params.resource).toBe(runtimeEndpointFor(channel.channelRef));
  });
});

/**
 * The tri-state scope matrix on `service_channel.required_scopes` — the same
 * semantics `mcp_server.required_scopes` had: NULL inherits the deployment
 * default, an explicit empty array disables the scope check, an override
 * replaces (never merges with) the default. The AS mints tokens scoped to
 * default ∩ the ID-JAG's downscope, so an IdP that grants less than required
 * produces a token the resolver rejects.
 */
describe("channel scope gate (tri-state)", () => {
  async function setScopes(channelId: string, requiredScopes: string[] | null) {
    const { serviceChannel } = await import("@/lib/db/schema");
    await db.update(serviceChannel).set({ requiredScopes }).where(eq(serviceChannel.id, channelId));
  }

  it("NULL inherits the deployment default; a default-scoped token passes", async () => {
    process.env.OAUTH_DEFAULT_SCOPES = "mcp:basic";
    _resetConfigCache();
    const channel = await createSsoChannel("scope-null-ok");
    const token = await mintToken(channel.channelRef);
    const resolved = await resolveRuntimeChannelForRequest(
      channel.channelRef,
      toolCallRequest(channel.channelRef, token),
    );
    expect(resolved.ok).toBe(true);
  });

  it("NULL + default: a token downscoped away from the default is rejected", async () => {
    process.env.OAUTH_DEFAULT_SCOPES = "mcp:basic";
    _resetConfigCache();
    const channel = await createSsoChannel("scope-null-miss");
    // The IdP downscopes to something else → the mint intersects to nothing.
    const token = await mintToken(channel.channelRef, undefined, "other:scope");
    const resolved = await resolveRuntimeChannelForRequest(
      channel.channelRef,
      toolCallRequest(channel.channelRef, token),
    );
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) expect(resolved.code).toBe("insufficient_scope");
  });

  it("an override replaces the default — a default-scoped token is rejected", async () => {
    process.env.OAUTH_DEFAULT_SCOPES = "mcp:basic";
    _resetConfigCache();
    const channel = await createSsoChannel("scope-override");
    await setScopes(channel.id, ["mcp:admin"]);
    const token = await mintToken(channel.channelRef);
    const resolved = await resolveRuntimeChannelForRequest(
      channel.channelRef,
      toolCallRequest(channel.channelRef, token),
    );
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) expect(resolved.code).toBe("insufficient_scope");
  });

  it("an explicit empty array disables the check — a scopeless token passes", async () => {
    process.env.OAUTH_DEFAULT_SCOPES = "mcp:basic";
    _resetConfigCache();
    const channel = await createSsoChannel("scope-empty");
    await setScopes(channel.id, []);
    const token = await mintToken(channel.channelRef, undefined, "other:scope");
    const resolved = await resolveRuntimeChannelForRequest(
      channel.channelRef,
      toolCallRequest(channel.channelRef, token),
    );
    expect(resolved.ok).toBe(true);
  });
});
