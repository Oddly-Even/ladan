/**
 * `GET /api/uploads/[id]` — download staged bytes.
 *
 * Mostly here for parity + ops debug. The production consume path
 * (LLM-driven `ingest_urls`) reads bytes from S3 server-internally via
 * `performMcpUploadFromStaging` — it doesn't go through this HTTP endpoint.
 *
 * Auth: ANY known bearer (admin OR per-MCP-server). Same shape as
 * `POST /api/uploads` — staging is generic across MCP scopes.
 */
import { Readable } from "node:stream";
import { matchesAdminBearer } from "@/lib/auth/admin-guard";
import { loadStagedFile } from "@/lib/files/staged-files";
import { s3Storage } from "@/lib/files/storage";
import { resolveMcpServerByBearerOnly } from "@/lib/mcp/mcp-servers";
import { mcpJsonError, mcpOptionsResponse, withMcpCors } from "@/lib/mcp/cors";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const BEARER_PREFIX_LEN = "Bearer ".length;

type Params = Promise<{ id: string }>;

async function authorizeBearer(authHeader: string): Promise<boolean> {
  if (!authHeader.startsWith("Bearer ")) return false;
  const token = authHeader.slice(BEARER_PREFIX_LEN).trim();
  if (matchesAdminBearer(token)) return true;
  return (await resolveMcpServerByBearerOnly(token)) !== null;
}

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

export async function GET(request: Request, ctx: { params: Params }): Promise<Response> {
  const { id } = await ctx.params;
  const authHeader = request.headers.get("authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return mcpJsonError(401, { error: "missing bearer" });
  }
  if (!(await authorizeBearer(authHeader))) {
    return mcpJsonError(401, {
      error: "invalid bearer (admin or per-MCP-server bearer required)",
    });
  }

  const row = await loadStagedFile(id);
  if (!row) {
    return mcpJsonError(404, { error: "staged file not found" });
  }

  let stream: Readable;
  try {
    stream = await s3Storage().get(row.storageKey);
  } catch (err) {
    logger.error({ err, storageKey: row.storageKey }, "staged-file download: s3 get failed");
    return mcpJsonError(502, { error: "storage read failed" });
  }

  const safeFilename = encodeURIComponent(row.name);
  return withMcpCors(
    new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
      status: 200,
      headers: {
        "Content-Type": row.mimeType,
        "Content-Length": String(row.sizeBytes),
        "Content-Disposition": `attachment; filename*=UTF-8''${safeFilename}`,
        "Cache-Control": "private, no-store",
      },
    }),
  );
}
