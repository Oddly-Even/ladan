/**
 * Playground dispatcher that runs a tool through the actual MCP wire
 * (InMemoryTransport pair → McpServer → Client.callTool). This is the
 * canonical path for the operator playground: same code as production,
 * different transport.
 *
 * Why this beats the older `runToolOnServer` for new tool kinds:
 *   - No per-kind dispatch table to maintain (`runTool` has a switch).
 *   - Tools that read `ctx.sessionId` (file-workbench's qa/summarize/
 *     list_files/delete_file) work end-to-end with a synthetic session id.
 *   - Result shape is uniform across all kinds — the raw MCP text content,
 *     plus an `isError` flag the SDK already surfaces.
 */
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig } from "@/lib/config";
import { loadMcpServerBySlug } from "@/lib/mcp/mcp-servers";
import { createMcpServerInstance } from "@/lib/mcp/server";
import type { ToolContext } from "@/lib/mcp/templates/types";

/**
 * The InMemoryTransport's `sessionId` is what the SDK exposes to tool
 * callbacks as `extra.sessionId`. The protocol's real session machinery
 * lives in the Streamable HTTP transport (initialize handshake → server
 * mints id → client echoes); for the in-process playground we skip the
 * handshake and just set the id directly. Same value reaches the tools.
 */

export type PlaygroundResult = {
  /** Concatenated text content from the MCP tool response. */
  text: string;
  /** True when the tool surfaced an error (auth, validation, runtime). */
  isError: boolean;
};

export type RunToolViaMcpInput = {
  serverSlug: string;
  toolName: string;
  /**
   * Args passed verbatim to `client.callTool`. The tool's Zod input schema
   * will validate; invalid shapes surface as `isError: true` with a clean
   * message in `text`.
   */
  args: Record<string, unknown>;
  /**
   * Operator-supplied or synthesized session id. file-workbench tools
   * require it; search_knowledge ignores it. Defaults to a random UUID so
   * casual test runs don't have to type one.
   */
  sessionId?: string;
};

export async function runToolViaMcp(input: RunToolViaMcpInput): Promise<PlaygroundResult> {
  const server = await loadMcpServerBySlug(input.serverSlug);
  if (!server) throw new Error(`MCP server "${input.serverSlug}" not found`);

  const ctx: ToolContext = {
    mcpServerId: server.id,
    mcpServerSlug: server.slug,
    publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
    // Operator-facing playground: no real OAuth caller. Tools that read
    // `ctx.caller` (e.g. grounding) fall back to the no-caller variant.
    caller: null,
  };

  const mcpServer = await createMcpServerInstance({
    mcpServerId: server.id,
    ctx,
  });

  const sessionId = input.sessionId ?? randomUUID();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  // Set BEFORE connect: the SDK captures the transport reference at connect
  // time and reads `transport.sessionId` when populating `extra.sessionId`.
  serverTransport.sessionId = sessionId;
  await mcpServer.connect(serverTransport);
  const client = new Client({ name: "playground", version: "1.0.0" });
  await client.connect(clientTransport);

  try {
    const result = (await client.callTool({
      name: input.toolName,
      arguments: input.args,
    })) as { content?: Array<{ type: string; text?: string }>; isError?: boolean };
    const text = (result.content ?? [])
      .filter((c) => c.type === "text" && typeof c.text === "string")
      .map((c) => c.text as string)
      .join("\n");
    return { text, isError: !!result.isError };
  } finally {
    await client.close().catch(() => {});
  }
}
