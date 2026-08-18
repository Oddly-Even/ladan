/**
 * System mounts: `/mcp/management` and `/mcp/grounding` are code-registered
 * surfaces with NO `mcp_server` row behind them (migration 0163 deleted the
 * seeded rows). Wire-level over the real route handler:
 *   - the management mount serves its discovery surface to a grant carrying
 *     the explicit-only `management` capability, on an empty mcp_server table;
 *   - a grant WITHOUT the capability sees no management tools;
 *   - the grounding mount serves `get_chat_grounding` built from
 *     `instance_settings` (name + extra context);
 *   - the mount slugs are refused at endpoint-mint time (a row would be
 *     permanently shadowed).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createApiKey } from "@/lib/auth/api-keys";
import {
  upsertInstanceSettings,
  invalidateInstanceSettingsCache,
} from "@/lib/instance-settings/store";
import { createServiceDraftCommand } from "@/lib/commands/services";
import { makeAuthzContext, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { closeQueueConnections } from "@/lib/queue/queues";
import { startMcpRouteServer, type McpRouteServer } from "../helpers/mcp-route-server";
import { TEST_MCP_PROTOCOL_VERSION } from "../helpers/mcp-protocol";
import "@/mcp-templates";

let httpServer: McpRouteServer;

afterAll(async () => {
  await httpServer?.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  httpServer ??= await startMcpRouteServer();
  await db.execute(
    sql`TRUNCATE api_key, api_key_collection, instance_settings RESTART IDENTITY CASCADE`,
  );
  invalidateInstanceSettingsCache();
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
    protocolVersion: TEST_MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "mount-test", version: "1.0.0" },
  },
};

async function listToolNames(url: string, bearer: string): Promise<string[]> {
  const init = await rpc(url, bearer, INITIALIZE);
  expect(init.status).toBe(200);
  const list = await rpc(url, bearer, { method: "tools/list" }, init.sessionId!);
  expect(list.status).toBe(200);
  const result = list.body.result as { tools?: { name: string }[] } | undefined;
  return (result?.tools ?? []).map((t) => t.name);
}

describe("the management mount", () => {
  it("serves the control plane with zero mcp_server rows", async () => {
    const admin = await createApiKey({
      name: "admin",
      surfaces: ["mcp"],
      capabilities: ["management"],
    });
    const names = await listToolNames(httpServer.endpoint("management"), admin.cleartext);
    // Discovery is the mount's default: meta-tools + the two pinned
    // orientation tools; the long tail stays behind search/load.
    expect(names).toContain("search_tools");
    expect(names).toContain("load_tools");
    expect(names).toContain("list_collections");
    expect(names).toContain("list_services");
  });

  it("hides the control plane from a grant without the management capability", async () => {
    const plain = await createApiKey({ name: "plain", surfaces: ["mcp"] });
    const names = await listToolNames(httpServer.endpoint("management"), plain.cleartext);
    // The capability filter empties the member surface — the pinned
    // orientation tools disappear with it. Discovery's structural meta-tools
    // remain but have nothing to search or load.
    expect(names).not.toContain("list_collections");
    expect(names).not.toContain("list_mcp_servers");
    expect(names.filter((n) => n !== "search_tools" && n !== "load_tools")).toEqual([]);
  });

  it("still requires a bearer", async () => {
    const res = await fetch(httpServer.endpoint("management"), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...INITIALIZE }),
    });
    expect(res.status).toBe(401);
    // api_key-only surfaces advertise no resource_metadata — the hint is
    // reserved for OAuth surfaces whose PRM document actually exists.
    expect(res.headers.get("www-authenticate") ?? "").not.toContain("resource_metadata");
  });
});

describe("the grounding mount", () => {
  it("serves get_chat_grounding built from instance settings", async () => {
    await upsertInstanceSettings({
      instanceName: "Testkommunen",
      defaultLocale: "sv",
      timezone: "Europe/Stockholm",
      groundingExtraContext: "Budgetåret är brutet: juli–juni.",
    });
    const grant = await createApiKey({ name: "chatter", surfaces: ["mcp"] });
    const url = httpServer.endpoint("grounding");

    const names = await listToolNames(url, grant.cleartext);
    expect(names).toContain("get_chat_grounding");

    const init = await rpc(url, grant.cleartext, INITIALIZE);
    const call = await rpc(
      url,
      grant.cleartext,
      { method: "tools/call", params: { name: "get_chat_grounding", arguments: {} } },
      init.sessionId!,
    );
    expect(call.status).toBe(200);
    const result = call.body.result as { content?: { type: string; text?: string }[] };
    const text = (result.content ?? []).map((c) => c.text ?? "").join("\n");
    expect(text).toContain("Testkommunen");
    expect(text).toContain("Budgetåret är brutet");
  });
});

describe("mount slugs are reserved", () => {
  function admin(): AuthzContext {
    return makeAuthzContext({
      actorKind: "operator",
      actorRef: "user-admin",
      ability: abilityForRole("admin"),
    });
  }

  it("service slug minting steps around the mount slugs", async () => {
    // Services share /dcat/{slug} with the mounts and win the resolution —
    // a service literally named after a mount would shadow its catalog, so
    // the slug generator skips those names.
    const svc = await createServiceDraftCommand(admin(), { name: "Management" });
    expect(svc.slug).not.toBe("management");
    const svc2 = await createServiceDraftCommand(admin(), { name: "Grounding" });
    expect(svc2.slug).not.toBe("grounding");
  });
});
