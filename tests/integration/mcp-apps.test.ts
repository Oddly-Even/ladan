/**
 * MCP Apps (SEP-1865) protocol contract, driven end-to-end through the live
 * streamable-HTTP endpoint with the MCP Inspector CLI.
 *
 * The dev-only `apps-demo` template exposes one tool (`show_greeting`) that
 * declares an associated UI resource via `_meta.ui.resourceUri`, and serves
 * that resource at a `ui://` URI with the MCP-apps mimeType. This needs no
 * crawl, embeddings, models, or S3 — it exists purely to exercise the apps
 * flow.
 *
 * What the spec requires and we assert here:
 *   - the tool carries `_meta.ui.resourceUri` → `ui://…`
 *   - that URI is a readable resource with mimeType `text/html;profile=mcp-app`
 *   - the tool call returns `content` + `structuredContent` (the data the
 *     host injects into the rendered UI)
 *
 * Pixel-level iframe rendering is out of scope for the standard Inspector —
 * see the mcp-inspector-testing skill.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { closeQueueConnections } from "@/lib/queue/queues";
import { MCP_APP_MIME_TYPE } from "@/lib/mcp/tools/apps-demo";
import { startMcpRouteServer, type McpRouteServer } from "../helpers/mcp-route-server";
import {
  runInspector,
  type ResourceReadResult,
  type ResourcesListResult,
  type ToolCallResult,
  type ToolsListResult,
} from "../helpers/mcp-inspector";
// Side-effect: register the bundled templates (apps-demo is dev-only).
import "@/mcp-templates";

let httpServer: McpRouteServer;

const GREETING_RESOURCE_URI = "ui://apps-demo/greeting-card";

beforeAll(async () => {
  httpServer = await startMcpRouteServer();
});

afterAll(async () => {
  await httpServer.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE mcp_server RESTART IDENTITY CASCADE`);
});

async function appsDemoServer(slug: string) {
  return createMcpServerFromTemplate({
    slug,
    name: `Apps demo ${slug}`,
    templateId: "apps-demo",
    parameterValues: {},
    auth: { mode: "none" },
  });
}

describe("MCP Apps — protocol contract over the Inspector", () => {
  it("tools/list exposes the tool's _meta.ui.resourceUri", async () => {
    const server = await appsDemoServer("apps-demo-toolmeta");
    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "tools/list",
    })) as ToolsListResult;

    const tool = out.tools.find((t) => t.name === "show_greeting");
    expect(tool).toBeDefined();
    expect(tool!._meta?.ui?.resourceUri).toBe(GREETING_RESOURCE_URI);
  });

  it("resources/list advertises the ui:// resource with the MCP-apps mimeType", async () => {
    const server = await appsDemoServer("apps-demo-reslist");
    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "resources/list",
    })) as ResourcesListResult;

    const res = out.resources.find((r) => r.uri === GREETING_RESOURCE_URI);
    expect(res).toBeDefined();
    expect(res!.mimeType).toBe(MCP_APP_MIME_TYPE);
  });

  it("resources/read returns the HTML app bundle", async () => {
    const server = await appsDemoServer("apps-demo-resread");
    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "resources/read",
      resourceUri: GREETING_RESOURCE_URI,
    })) as ResourceReadResult;

    const contents = out.contents.find((c) => c.uri === GREETING_RESOURCE_URI);
    expect(contents).toBeDefined();
    expect(contents!.mimeType).toBe(MCP_APP_MIME_TYPE);
    expect(contents!.text).toContain("<!doctype html>");
    expect(contents!.text).toContain("apps-demo/greeting-card");
    // The view adopts the host's look via the documented ext-apps style vars.
    expect(contents!.text).toContain("<style>");
    expect(contents!.text).toContain("var(--color-text-primary");
  });

  it("tools/call returns content + structuredContent for the UI to render", async () => {
    const server = await appsDemoServer("apps-demo-call");
    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "tools/call",
      toolName: "show_greeting",
      toolArgs: { name: "Ada" },
    })) as ToolCallResult;

    expect(out.isError).not.toBe(true);
    const text = out.content.find((b) => b.type === "text")?.text ?? "";
    expect(text).toContain("Ada");
    expect(out.structuredContent?.name).toBe("Ada");
    expect(String(out.structuredContent?.greeting)).toContain("Ada");
  });
});
