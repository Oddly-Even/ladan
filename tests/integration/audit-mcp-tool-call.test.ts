/**
 * End-to-end: a `tools/call` POST through the MCP route writes one
 * `audit_log` row with `action='mcp.tool.call'`, the right `tool_name`,
 * a redacted params blob, and matching latency. Also covers the
 * `mcp.session.reconstitute` action emitted when the route rehydrates
 * a session id it has never seen.
 *
 * Uses a collection-less workbench channel so we get a minimal-setup
 * runtime surface with real tools (`list_files`, `query_table`) without
 * having to crawl or embed anything first.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { POST as mcpRoutePost } from "@/app/mcp/runtime/[channelRef]/route";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { seedWorkbenchChannel } from "../helpers/seed-collection";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the bundled file-workbench template.
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, service, service_channel, service_collection, collection, embedding_model, embedding_cache, completion_model, provider_credential, api_key, api_key_collection, audit_log RESTART IDENTITY CASCADE`,
  );
});

async function setupServer(slug: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: DIM,
  });
  await createCompletionModel({
    name: `${slug}-chat`,
    providerCredentialId: cred.id,
    modelName: "gpt-4o-mini",
  });
  const { surface, grant, channel } = await seedWorkbenchChannel(slug);
  return {
    server: {
      ...surface,
      mcpBearerToken: grant.cleartext,
      channelRef: channel.channelRef,
      grantId: grant.id,
    },
  };
}

function jsonRpcRequest(
  channelRef: string,
  bearer: string,
  sessionId: string,
  body: unknown,
): Request {
  return new Request(`http://localhost:3001/mcp/runtime/${channelRef}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
      "mcp-session-id": sessionId,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(body),
  });
}

describe("audit_log — mcp.tool.call", () => {
  it("writes one row per tools/call with action=mcp.tool.call and the correct tool_name", async () => {
    const { server } = await setupServer("audit-mcp-listfiles");
    const sessionId = "audit-session-1";
    const req = jsonRpcRequest(server.channelRef, server.mcpBearerToken, sessionId, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_files", arguments: {} },
    });
    const res = await mcpRoutePost(req, {
      params: Promise.resolve({ channelRef: server.channelRef }),
    });
    expect(res.status).toBe(200);

    const rows = await db
      .select()
      .from(auditLog)
      .where(sql`action = 'mcp.tool.call'`);
    expect(rows).toHaveLength(1);
    const r = rows[0]!;
    expect(r.actorKind).toBe("api-key");
    // actorRef is the resolved api_key.id — the channel's own grant.
    expect(r.actorRef).toBe(server.grantId);
    expect(r.sessionRef).toBe(sessionId);
    expect(r.targetType).toBe("service_channel");
    expect(r.toolName).toBe("list_files");
    expect(r.result).toBe("ok");
    expect(typeof r.latencyMs).toBe("number");
    expect((r.latencyMs ?? -1) >= 0).toBe(true);
  });

  it("redacts sensitive arguments before storage", async () => {
    const { server } = await setupServer("audit-mcp-redact");
    const sessionId = "audit-session-redact";
    // file-workbench's list_files takes no arguments, but the redactor
    // runs on *whatever* is in params.arguments regardless of the tool —
    // so we can feed it a payload with sensitive fields and assert the
    // stored copy is redacted.
    const req = jsonRpcRequest(server.channelRef, server.mcpBearerToken, sessionId, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "list_files",
        arguments: {
          query: "find me id 700101-1234",
          authorization: "Bearer should-be-scrubbed",
        },
      },
    });
    await mcpRoutePost(req, { params: Promise.resolve({ channelRef: server.channelRef }) });

    const [row] = await db
      .select()
      .from(auditLog)
      .where(sql`action = 'mcp.tool.call'`);
    expect(row).toBeDefined();
    const params = row!.params as { arguments: Record<string, string> };
    expect(params.arguments.authorization).toBe("[REDACTED]");
    expect(params.arguments.query).toBe("find me id [REDACTED]");
  });

  it("also writes a mcp.session.reconstitute row when rehydrating an unknown session id", async () => {
    const { server } = await setupServer("audit-mcp-reconstitute");
    const sessionId = "audit-session-cold";
    const req = jsonRpcRequest(server.channelRef, server.mcpBearerToken, sessionId, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_files", arguments: {} },
    });
    await mcpRoutePost(req, { params: Promise.resolve({ channelRef: server.channelRef }) });

    const actions = await db
      .select({ action: auditLog.action, sessionRef: auditLog.sessionRef })
      .from(auditLog)
      .orderBy(auditLog.seq);
    // Exactly two rows: reconstitute (logged first because it's the path
    // wrapper), then the tool.call itself.
    expect(actions.map((a) => a.action)).toEqual(["mcp.session.reconstitute", "mcp.tool.call"]);
    expect(actions[0]!.sessionRef).toBe(sessionId);
    expect(actions[1]!.sessionRef).toBe(sessionId);
  });

  it("audit row's row_hash chains from the previous row", async () => {
    const { server } = await setupServer("audit-mcp-chain");
    const sessionId = "audit-session-chain";
    for (let i = 0; i < 3; i++) {
      const req = jsonRpcRequest(server.channelRef, server.mcpBearerToken, sessionId, {
        jsonrpc: "2.0",
        id: i + 1,
        method: "tools/call",
        params: { name: "list_files", arguments: { i } },
      });
      await mcpRoutePost(req, { params: Promise.resolve({ channelRef: server.channelRef }) });
    }
    const rows = await db.select().from(auditLog).orderBy(auditLog.seq);
    // Each tool call writes (reconstitute + tool.call) since sessions are
    // stateless across requests on this path, so we expect 6 rows.
    expect(rows.length).toBeGreaterThanOrEqual(6);
    // Walk the chain
    for (let i = 1; i < rows.length; i++) {
      expect(Buffer.from(rows[i]!.prevHash).equals(Buffer.from(rows[i - 1]!.rowHash))).toBe(true);
    }
  });
});
