/**
 * Playground dispatcher that runs a single tool through the actual MCP wire
 * (InMemoryTransport pair → McpServer → Client.callTool). This is the
 * canonical path for the operator per-tool Test dialog: same code as
 * production, different transport.
 *
 * The connect/teardown lives in `connectPlaygroundMcpClient` so the chat
 * preview (which needs `listTools()` + a long-lived client across a streaming
 * tool loop) shares one code path with this one-shot dispatcher.
 *
 * Why this beats the older `runToolOnServer` for new tool kinds:
 *   - No per-kind dispatch table to maintain (`runTool` has a switch).
 *   - Tools that read `ctx.sessionId` (file-workbench's qa/summarize/
 *     list_files/delete_file) work end-to-end with a synthetic session id.
 *   - Result shape is uniform across all kinds — the raw MCP text content,
 *     plus an `isError` flag the SDK already surfaces.
 */
import { connectPlaygroundMcpClient } from "@/lib/mcp/tools/playground-mcp-client";
import type { UserRole } from "@/lib/auth/rbac";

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
  /**
   * Test under an Access grant's effective scope. When set, the tool runs with
   * the grant's collection + capability ceiling applied (same as the wire) — so
   * a clamped retrieval tool only sees the grant's collections. Omit for the
   * plain endpoint playground.
   */
  apiKeyId?: string;
  /**
   * The operator running the test, threaded onto `ctx.actor` so privileged
   * tools (management ops) authorize against their RBAC role — the same wiring
   * the playground chat route uses. Absent ⇒ those tools deny.
   */
  operator?: { userId: string; role: UserRole };
};

export async function runToolViaMcp(input: RunToolViaMcpInput): Promise<PlaygroundResult> {
  const { client, close } = await connectPlaygroundMcpClient({
    serverSlug: input.serverSlug,
    sessionId: input.sessionId,
    apiKeyId: input.apiKeyId,
    operator: input.operator,
  });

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
    await close();
  }
}
