/**
 * Plan-mode tool surface (`planMode`) across the three exposures, driven
 * through the in-memory playground client against the management template
 * (read-only list ops + non-destructive write ops behind discovery — the
 * playground chat's planning-pass scenario).
 *
 * Done-when criteria:
 *   1. Flat: mutating tools stay listed; calling one defers (non-error
 *      "Plan mode" text + `plan_deferred` marker) and writes nothing; invalid
 *      arguments still fail validation; read-only tools execute for real.
 *   2. Discovery: the stub is searchable and loadable like any member, and
 *      calling it defers.
 *   3. Code mode: `search_docs` lists the mutating member; calling it inside
 *      `run_code` throws the "Plan mode" error (after arg validation);
 *      read-only members execute for real.
 *   4. `readOnlyToolsOnly` keeps its hard-filter contract (the public
 *      completion-endpoint chat): mutating tools are not listed at all.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { piiSafeValue } from "@/lib/db/schema";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import {
  connectPlaygroundMcpClient,
  type PlaygroundMcpConnection,
} from "@/lib/mcp/tools/playground-mcp-client";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE mcp_server, pii_safe_value RESTART IDENTITY CASCADE`);
  await createMcpServerFromTemplate({
    slug: "mgmt-plan",
    name: "Management plan-mode",
    templateId: "management",
    parameterValues: {},
    auth: { mode: "api_key" },
  });
});

const ADMIN = { userId: "test-admin", role: "admin" as const };

type ToolResult = {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
};

function toolText(result: ToolResult): string {
  return result.content?.find((c) => c.type === "text")?.text ?? "";
}

async function withConn(
  opts: Partial<Parameters<typeof connectPlaygroundMcpClient>[0]>,
  fn: (conn: PlaygroundMcpConnection) => Promise<void>,
) {
  const conn = await connectPlaygroundMcpClient({
    serverSlug: "mgmt-plan",
    operator: ADMIN,
    ...opts,
  });
  try {
    await fn(conn);
  } finally {
    await conn.close();
  }
}

describe("plan mode — flat exposure", () => {
  it("lists mutating tools, defers their calls, and writes nothing", async () => {
    await withConn({ exposure: ["flat"], planMode: true }, async (conn) => {
      const names = (await conn.client.listTools()).tools.map((t) => t.name);
      expect(names).toContain("add_pii_safe_value");
      expect(names).toContain("list_pii_safe_values");

      const res = (await conn.client.callTool({
        name: "add_pii_safe_value",
        arguments: { kind: "email", value: "info@example.com" },
      })) as ToolResult;
      expect(res.isError).not.toBe(true);
      expect(toolText(res)).toMatch(/plan mode/i);
      expect(res.structuredContent?.plan_deferred).toBe(true);

      const rows = await db.select().from(piiSafeValue);
      expect(rows).toHaveLength(0);
    });
  });

  it("still validates arguments against the real input schema", async () => {
    await withConn({ exposure: ["flat"], planMode: true }, async (conn) => {
      const res = (await conn.client.callTool({
        name: "add_pii_safe_value",
        arguments: { kind: "email" },
      })) as ToolResult;
      expect(res.isError).toBe(true);
      expect(toolText(res)).toMatch(/invalid arguments/i);
      expect(toolText(res)).not.toMatch(/plan mode/i);
    });
  });

  it("runs read-only tools for real", async () => {
    await withConn({ exposure: ["flat"], planMode: true }, async (conn) => {
      const res = (await conn.client.callTool({
        name: "list_pii_safe_values",
        arguments: {},
      })) as ToolResult;
      expect(res.isError).not.toBe(true);
      expect(res.structuredContent?.plan_deferred).toBeUndefined();
    });
  });
});

describe("plan mode — discovery exposure (server default)", () => {
  it("finds, loads, and defers a mutating tool through the handshake", async () => {
    await withConn({ exposure: null, planMode: true }, async (conn) => {
      const found = (await conn.client.callTool({
        name: "search_tools",
        arguments: { query: "pii safe value" },
      })) as ToolResult;
      expect(toolText(found)).toContain("add_pii_safe_value");

      const loaded = (await conn.client.callTool({
        name: "load_tools",
        arguments: { names: ["add_pii_safe_value"] },
      })) as ToolResult;
      expect(toolText(loaded)).toMatch(/activated/i);

      const res = (await conn.client.callTool({
        name: "add_pii_safe_value",
        arguments: { kind: "email", value: "info@example.com" },
      })) as ToolResult;
      expect(res.isError).not.toBe(true);
      expect(res.structuredContent?.plan_deferred).toBe(true);
      expect(await db.select().from(piiSafeValue)).toHaveLength(0);
    });
  });
});

describe("plan mode — code exposure", () => {
  it("lists the mutating member in search_docs but throws on call", async () => {
    await withConn({ exposure: ["code"], planMode: true }, async (conn) => {
      const names = (await conn.client.listTools()).tools.map((t) => t.name);
      expect(names.sort()).toEqual(["run_code", "search_docs"]);

      const docs = (await conn.client.callTool({
        name: "search_docs",
        arguments: { query: "pii safe value" },
      })) as ToolResult;
      expect(toolText(docs)).toContain("add_pii_safe_value");

      const res = (await conn.client.callTool({
        name: "run_code",
        arguments: {
          code: "return await codemode.add_pii_safe_value({ kind: 'email', value: 'info@example.com' });",
        },
      })) as ToolResult;
      expect(res.isError).toBe(true);
      expect(toolText(res)).toMatch(/plan mode/i);
      expect(await db.select().from(piiSafeValue)).toHaveLength(0);
    });
  });

  it("validates member arguments before deferring", async () => {
    await withConn({ exposure: ["code"], planMode: true }, async (conn) => {
      const res = (await conn.client.callTool({
        name: "run_code",
        arguments: { code: "return await codemode.add_pii_safe_value({ kind: 'email' });" },
      })) as ToolResult;
      expect(res.isError).toBe(true);
      expect(toolText(res)).toMatch(/invalid arguments/i);
      expect(toolText(res)).not.toMatch(/plan mode/i);
    });
  });

  it("runs read-only members for real", async () => {
    await withConn({ exposure: ["code"], planMode: true }, async (conn) => {
      const res = (await conn.client.callTool({
        name: "run_code",
        arguments: { code: "return await codemode.list_pii_safe_values({});" },
      })) as ToolResult;
      expect(res.isError).not.toBe(true);
    });
  });
});

describe("readOnlyToolsOnly keeps the hard-filter contract", () => {
  it("does not list mutating tools at all", async () => {
    await withConn({ exposure: ["flat"], readOnlyToolsOnly: true }, async (conn) => {
      const names = (await conn.client.listTools()).tools.map((t) => t.name);
      expect(names).toContain("list_pii_safe_values");
      expect(names).not.toContain("add_pii_safe_value");
    });
  });
});
