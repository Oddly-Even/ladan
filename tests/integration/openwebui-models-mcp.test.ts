/**
 * End-to-end MCP test for the openwebui-models integration: a server
 * provisioned against a stored connection exposes the model-admin tools, and
 * a tool call flows through the builder → connection decrypt → OpenWebUI
 * client → (stubbed) HTTP. Confirms the read path and the confirm-gated
 * mutating path. OpenWebUI itself is stubbed via a fetch mock.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { openwebuiConnection } from "@/lib/db/schema";
import { createConnection } from "@/lib/openwebui/connection";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { connectPlaygroundMcpClient } from "@/lib/mcp/tools/playground-mcp-client";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

type ToolResult = {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: { result?: unknown };
};

function toolText(result: ToolResult): string {
  return result.content?.find((c) => c.type === "text")?.text ?? "";
}

/** Minimal in-memory OpenWebUI; returns the recorded update body for assertions. */
function stubOpenWebUi() {
  const updates: { url: string; body: unknown }[] = [];
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const json = (body: unknown, status = 200) =>
      ({ ok: status < 300, status, text: async () => JSON.stringify(body) }) as Response;

    // List is the admin `/export` route (a flat array); the bare `/` route was
    // removed upstream. Get reads `model?id=`; update POSTs to `model/update`
    // with the id in the body (no query param) — see src/lib/openwebui/client.ts.
    if (url.endsWith("/api/v1/models/export")) return json([{ id: "m1", name: "Model One" }]);
    if (url.includes("/api/v1/models/model?id=")) {
      return json({ id: "m1", name: "Model One", params: { temperature: 0.2, system: "old" } });
    }
    if (url.endsWith("/api/v1/models/model/update") && method === "POST") {
      updates.push({ url, body: JSON.parse(init!.body as string) });
      return json({ id: "m1", updated: true });
    }
    return json({}, 404);
  });
  vi.stubGlobal("fetch", fn);
  return { updates };
}

let connectionId: string;

beforeEach(async () => {
  await db.execute(sql`TRUNCATE mcp_server RESTART IDENTITY CASCADE`);
  await db.delete(openwebuiConnection);
  const conn = await createConnection({
    label: "Prod",
    baseUrl: "https://chat.example.org",
    adminToken: "admin-token-xyz",
  });
  connectionId = conn.id;
  await createMcpServerFromTemplate({
    slug: "owui",
    name: "OpenWebUI models",
    templateId: "openwebui-models",
    parameterValues: { connection_id: connectionId },
    auth: { mode: "api_key" },
  });
});

afterEach(() => vi.unstubAllGlobals());

afterAll(async () => {
  await db.delete(openwebuiConnection);
  await closeQueueConnections();
});

describe("openwebui-models MCP server", () => {
  it("exposes the model-admin tools", async () => {
    const conn = await connectPlaygroundMcpClient({ serverSlug: "owui" });
    try {
      const { tools } = await conn.client.listTools();
      const names = tools.map((t) => t.name);
      expect(names).toEqual(
        expect.arrayContaining([
          "list_models",
          "list_base_models",
          "get_model",
          "update_model",
          "create_model",
          "toggle_model",
          "delete_model",
        ]),
      );
    } finally {
      await conn.close();
    }
  });

  it("runs a read tool against the connected OpenWebUI", async () => {
    stubOpenWebUi();
    const conn = await connectPlaygroundMcpClient({ serverSlug: "owui" });
    try {
      const res = (await conn.client.callTool({
        name: "list_models",
        arguments: {},
      })) as ToolResult;
      expect(res.isError).toBeFalsy();
      expect(toolText(res)).toContain("Model One");
    } finally {
      await conn.close();
    }
  });

  it("requires confirmation before a mutating call, then performs it", async () => {
    const { updates } = stubOpenWebUi();
    // No elicitation handler → client declares no elicitation capability, so the
    // tool returns the needs-confirm fallback rather than performing the update.
    const conn = await connectPlaygroundMcpClient({ serverSlug: "owui" });
    try {
      const blocked = (await conn.client.callTool({
        name: "update_model",
        arguments: { model_id: "m1", system_prompt: "Be terse" },
      })) as ToolResult;
      expect(toolText(blocked)).toContain("confirm: true");
      expect(updates).toHaveLength(0);

      const done = (await conn.client.callTool({
        name: "update_model",
        arguments: { model_id: "m1", system_prompt: "Be terse", confirm: true },
      })) as ToolResult;
      expect(done.isError).toBeFalsy();
      expect(updates).toHaveLength(1);
      // GET→merge→POST: system overridden, prior temperature preserved.
      expect(updates[0]!.body).toMatchObject({
        params: { system: "Be terse", temperature: 0.2 },
      });
    } finally {
      await conn.close();
    }
  });
});
