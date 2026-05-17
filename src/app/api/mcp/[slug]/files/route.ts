/**
 * `/api/mcp/[slug]/files` — file-workbench REST upload endpoint.
 *
 * Auth: per-server bearer (same gate as `/mcp/[slug]`). The MCP wire is
 * JSON-only so binary bytes can't flow through tool calls — clients call
 * `upload_file` (the instruction tool) to learn this URL, then POST the
 * multipart body here. The returned `file_id` is then passed to qa/summarize
 * tools (Phases 2-3).
 *
 * Required header `Mcp-Session-Id` — opaque client-supplied scoping label.
 * See memory: project-mcp-session-header.
 */
import { resolveMcpServerByBearer } from "@/lib/mcp/mcp-servers";
import { performMcpUpload, McpUploadError } from "@/lib/files/mcp-upload";
import { mcpJsonError, mcpOptionsResponse, withMcpCors } from "@/lib/mcp/cors";

export const dynamic = "force-dynamic";

const BEARER_PREFIX = "Bearer ";

type Params = Promise<{ slug: string }>;

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

type AuthResult = { ok: true; mcpServerId: string } | { ok: false; response: Response };

async function resolveAuth(request: Request, slug: string): Promise<AuthResult> {
  const auth = request.headers.get("authorization") ?? "";
  if (!auth.startsWith(BEARER_PREFIX)) {
    return { ok: false, response: mcpJsonError(401, { error: "missing bearer" }) };
  }
  const token = auth.slice(BEARER_PREFIX.length).trim();
  const resolved = await resolveMcpServerByBearer(slug, token);
  if (!resolved) {
    return { ok: false, response: mcpJsonError(401, { error: "invalid bearer" }) };
  }
  return { ok: true, mcpServerId: resolved.id };
}

export async function POST(request: Request, ctx: { params: Params }): Promise<Response> {
  const { slug } = await ctx.params;

  const auth = await resolveAuth(request, slug);
  if (!auth.ok) return auth.response;

  const sessionId = request.headers.get("mcp-session-id")?.trim();
  if (!sessionId) {
    return mcpJsonError(400, {
      error:
        "missing Mcp-Session-Id header; call the upload_file MCP tool first to learn the upload contract",
    });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch (err) {
    return mcpJsonError(400, {
      error: `invalid multipart/form-data: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  const fileField = form.get("file");
  if (!(fileField instanceof File)) {
    return mcpJsonError(400, {
      error: "missing `file` form field (multipart/form-data)",
    });
  }

  try {
    const result = await performMcpUpload(slug, sessionId, fileField);
    return withMcpCors(
      new Response(JSON.stringify(result), {
        status: 202,
        headers: { "content-type": "application/json" },
      }),
    );
  } catch (err) {
    if (err instanceof McpUploadError) {
      return withMcpCors(
        new Response(JSON.stringify({ error: err.message, ...(err.extra ?? {}) }), {
          status: err.status,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    throw err;
  }
}
