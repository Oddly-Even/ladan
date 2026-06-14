/**
 * REST tool invocation for an MCP server's OpenAPI projection. `POST` with a
 * JSON body matching the tool's input schema runs the tool through the same
 * in-process MCP path as the wire and returns the result as Markdown text
 * (`toRestToolText`) — the flattened tool/resource text without the
 * `structuredContent`/`_meta` channels, since OpenWebUI (the consumer of this
 * surface) feeds the whole body back to the model and renders it raw.
 *
 * Auth + projection gating mirror `/mcp/{slug}` (see
 * `src/lib/mcp/rest-projection.ts`). Every call lands in `audit_log` as
 * `mcp.tool.call` — same action as the MCP wire — so both transports share one
 * audit trail (`params.transport` distinguishes them).
 */
import { mcpJsonError, mcpOptionsResponse, withMcpCors } from "@/lib/mcp/cors";
import {
  connectRestProjectionClient,
  deriveRestSessionId,
  listProjectedTools,
  projectedSessionToolNames,
  resolveRestProjection,
  restProjectionAuditActor,
} from "@/lib/mcp/rest-projection";
import { toRestToolText } from "@/lib/openapi/mcp-tool-spec";
import { recordAudit } from "@/lib/audit/recorder";
import { auditSourceIp } from "@/lib/audit/source-ip";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export const dynamic = "force-dynamic";

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ slug: string; toolName: string }> },
): Promise<Response> {
  const { slug, toolName } = await params;
  const resolution = await resolveRestProjection(slug, request);
  if (!resolution.ok) return resolution.response;

  // Parse the JSON body → tool arguments. An empty body means no arguments.
  let args: Record<string, unknown> = {};
  const raw = await request.text();
  if (raw.trim().length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return mcpJsonError(400, { error: "invalid JSON body" });
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return mcpJsonError(400, { error: "request body must be a JSON object" });
    }
    args = parsed as Record<string, unknown>;
  }

  // Per-chat session id for file-workbench continuity, derived from OpenWebUI's
  // `X-Session-Id` and namespaced by the api key (null for none-auth / no header).
  const sessionId = deriveRestSessionId(request, resolution.ctx.resolved);
  const sessionToolNames = await projectedSessionToolNames(resolution.ctx);

  // A session-scoped tool called without a derivable session can't honor the
  // multi-call contract (ingest → qa) — reject with a clear, actionable error
  // rather than silently starting a throwaway session whose files vanish.
  if (sessionToolNames.has(toolName) && !sessionId) {
    return mcpJsonError(400, {
      error:
        "this tool needs a chat session: send an X-Session-Id header (OpenWebUI does this automatically per chat)",
    });
  }

  const conn = await connectRestProjectionClient(resolution.ctx, { sessionId });
  const startedAt = Date.now();
  let response: Response | undefined;
  let auditResult: "ok" | "error" = "error";
  try {
    // Unknown / curated-out tool: it isn't in the projected set.
    const tools = await listProjectedTools(conn.client);
    if (!tools.some((t) => t.name === toolName)) {
      response = mcpJsonError(404, { error: "unknown_tool" });
    } else {
      try {
        const result = (await conn.client.callTool({
          name: toolName,
          arguments: args,
        })) as CallToolResult;
        auditResult = result.isError ? "error" : "ok";
        response = withMcpCors(
          new Response(toRestToolText(result), {
            status: 200,
            headers: { "content-type": "text/markdown; charset=utf-8" },
          }),
        );
      } catch (err) {
        // A thrown call is a protocol-level rejection (arguments failed the
        // tool's input schema) — distinct from a handled tool error, which
        // comes back as `isError: true` above.
        const message = err instanceof Error ? err.message : "tool call failed";
        response = mcpJsonError(400, { error: message });
      }
    }
  } finally {
    await conn.close();
  }

  const auditActor = restProjectionAuditActor(resolution.ctx.resolved);
  await recordAudit({
    action: "mcp.tool.call",
    actorKind: auditActor.actorKind,
    actorRef: auditActor.actorRef,
    sessionRef: sessionId,
    targetType: "mcp_server",
    targetId: resolution.ctx.resolved.id,
    toolName,
    params: {
      arguments: args,
      transport: "openapi",
      mcpServerId: resolution.ctx.resolved.id,
      ...auditActor.callerParams,
    },
    result: auditResult,
    latencyMs: Date.now() - startedAt,
    sourceIp: auditSourceIp(request),
  });

  return response ?? mcpJsonError(500, { error: "tool call failed" });
}
