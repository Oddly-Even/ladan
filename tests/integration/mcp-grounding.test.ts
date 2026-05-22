/**
 * Grounding MCP template: end-to-end + pure-function coverage.
 *
 * 1. `formatGroundingResponse` produces Swedish labels for sv-* locales,
 *    English labels otherwise, and assembles ISO + long date strings from
 *    `Intl.DateTimeFormat` in the configured timezone.
 * 2. A template-backed `mcp_server` with `template_id = "grounding"`
 *    exposes a single `get_chat_grounding` tool over InMemoryTransport;
 *    `tools/call` returns a markdown text block carrying the configured
 *    org name, language, timezone, extra context, and today's date in
 *    the pinned-clock locale.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { formatGroundingResponse } from "@/lib/mcp/tools/grounding";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the bundled `grounding` template.
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE mcp_server RESTART IDENTITY CASCADE`);
});

type TextBlock = { type: "text"; text: string };
type CallToolPayload = { content: Array<TextBlock | { type: string }> };

function textBlock(result: unknown): string {
  const r = result as CallToolPayload;
  const first = r.content.find((b): b is TextBlock => b.type === "text");
  if (!first) throw new Error(`no text content block: ${JSON.stringify(r.content)}`);
  return first.text;
}

async function connectedClient(mcpServerId: string) {
  const server = await createMcpServerInstance({
    mcpServerId,
    ctx: {
      mcpServerId,
      mcpServerSlug: "grounding-test",
      publicBaseUrl: "http://localhost:3001",
      caller: null,
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return { client };
}

describe("formatGroundingResponse", () => {
  // 2026-05-21 12:00:00 Europe/Stockholm == 2026-05-21T10:00:00Z
  const FIXED = new Date("2026-05-21T10:00:00Z");

  it("renders Swedish labels and locale-formatted date for sv-SE", () => {
    const out = formatGroundingResponse(
      {
        organizationName: "Sundsvalls kommun",
        language: "sv-SE",
        timezone: "Europe/Stockholm",
        extraContext: "Räkenskapsår: 1 jan – 31 dec.",
      },
      FIXED,
    );
    const text = textBlock(out);
    expect(text).toContain("## Aktuell kontext");
    expect(text).toContain("Sundsvalls kommun");
    expect(text).toContain("sv-SE");
    expect(text).toContain("Europe/Stockholm");
    expect(text).toContain("2026-05-21");
    // Long date contains the Swedish weekday + month. ICU spells these
    // lowercase in sv-SE: torsdag (Thursday), maj (May).
    expect(text.toLowerCase()).toContain("torsdag");
    expect(text.toLowerCase()).toContain("maj");
    expect(text).toContain("## Övrig kontext");
    expect(text).toContain("Räkenskapsår: 1 jan – 31 dec.");
  });

  it("falls back to English labels for non-sv locales", () => {
    const out = formatGroundingResponse(
      {
        organizationName: "City of Springfield",
        language: "en-US",
        timezone: "America/New_York",
      },
      FIXED,
    );
    const text = textBlock(out);
    expect(text).toContain("## Current context");
    expect(text).toContain("City of Springfield");
    expect(text).toContain("en-US");
    expect(text).toContain("America/New_York");
    // 2026-05-21T10:00:00Z is 2026-05-21 06:00 EDT, still the 21st.
    expect(text).toContain("2026-05-21");
    expect(text.toLowerCase()).toContain("thursday");
    expect(text).not.toContain("## Additional context");
  });

  it("omits the extra-context section when the parameter is blank", () => {
    const out = formatGroundingResponse(
      {
        organizationName: "Org",
        language: "sv-SE",
        timezone: "Europe/Stockholm",
        extraContext: "   ",
      },
      FIXED,
    );
    expect(textBlock(out)).not.toContain("## Övrig kontext");
  });
});

describe("template-backed MCP server (grounding template)", () => {
  // The end-to-end path uses the real wall clock — vi.useFakeTimers freezes
  // setTimeout, which the MCP transport handshake depends on. The
  // exact-date assertions live in the pure-function tests above; here we
  // only verify the template wiring (tool name + config-derived content +
  // an ISO date is present).
  it("exposes get_chat_grounding and returns the configured context", async () => {
    const server = await createMcpServerFromTemplate({
      slug: "grounding-mcp",
      name: "Grounding MCP",
      templateId: "grounding",
      parameterValues: {
        organization_name: "Sundsvalls kommun",
        language: "sv-SE",
        timezone: "Europe/Stockholm",
        extra_context: "Primär domän: sundsvall.se.",
      },
    });

    const { client } = await connectedClient(server.id);

    const tools = await client.listTools();
    expect(tools.tools.length).toBe(1);
    expect(tools.tools[0]!.name).toBe("get_chat_grounding");

    const result = await client.callTool({
      name: "get_chat_grounding",
      arguments: {},
    });
    const text = textBlock(result);
    expect(text).toContain("## Aktuell kontext");
    expect(text).toContain("Sundsvalls kommun");
    expect(text).toContain("sv-SE");
    expect(text).toContain("Europe/Stockholm");
    expect(text).toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(text).toContain("Primär domän: sundsvall.se.");
  });
});
