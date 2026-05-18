/**
 * `/api/files/[fileId]` — bytes download. Protocol-agnostic path; the URL
 * is what hosts persist (via the upload response's `url` field) and what
 * the file-workbench MCP `ingest_url` tool short-circuits on.
 *
 * Accepts two auth shapes (same as POST `/api/files`):
 *   1. **Per-MCP-server bearer** — bearer alone identifies the server.
 *   2. **ADMIN_SECRET + `X-Mcp-Server: <slug>` header** — admin path.
 *
 * Cross-server isolation: a bearer (or admin+slug) for server A cannot
 * fetch files belonging to server B even if the file_id is known (404).
 *
 * Returns the original bytes with the file's recorded MIME type, plus a
 * `Content-Disposition: attachment` header carrying the original filename.
 * Only `status='ready'` files are downloadable — earlier statuses get 409.
 */
import { eq } from "drizzle-orm";
import { Readable } from "node:stream";
import { db } from "@/lib/db/client";
import { uploadedFile } from "@/lib/db/schema";
import { matchesAdminBearer } from "@/lib/auth/admin-guard";
import { loadConfig } from "@/lib/config";
import { s3Storage } from "@/lib/files/storage";
import {
  findUniqueTemplateServer,
  loadMcpServerBySlug,
  resolveMcpServerByBearerOnly,
} from "@/lib/mcp/mcp-servers";
import { mcpJsonError, mcpOptionsResponse, withMcpCors } from "@/lib/mcp/cors";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const BEARER_PREFIX = "Bearer ";

type Params = Promise<{ fileId: string }>;

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

async function resolveAuth(
  request: Request,
): Promise<{ ok: true; mcpServerId: string } | { ok: false; response: Response }> {
  const auth = request.headers.get("authorization") ?? "";
  if (!auth.startsWith(BEARER_PREFIX)) {
    return {
      ok: false,
      response: mcpJsonError(401, {
        error:
          "missing bearer — supply ADMIN_SECRET (with `X-Mcp-Server: <slug>` header) or the per-MCP-server bearer.",
      }),
    };
  }
  const token = auth.slice(BEARER_PREFIX.length).trim();
  if (matchesAdminBearer(token)) {
    // Same resolution chain as POST /api/files (header → env → auto-detect).
    const headerSlug = request.headers.get("x-mcp-server")?.trim();
    let slug =
      headerSlug && headerSlug.length > 0
        ? headerSlug
        : loadConfig().FILE_STORAGE_DEFAULT_SERVER_SLUG;
    if (!slug) {
      const unique = await findUniqueTemplateServer("file-workbench");
      if (unique.count === 1) {
        slug = unique.slug;
      } else {
        return {
          ok: false,
          response: mcpJsonError(400, {
            error:
              unique.count === 0
                ? "no file-workbench MCP server is registered."
                : "multiple file-workbench MCP servers registered — set `X-Mcp-Server: <slug>` header or `FILE_STORAGE_DEFAULT_SERVER_SLUG` env.",
          }),
        };
      }
    }
    const server = await loadMcpServerBySlug(slug);
    if (!server) {
      return {
        ok: false,
        response: mcpJsonError(404, { error: `MCP server "${slug}" not found` }),
      };
    }
    return { ok: true, mcpServerId: server.id };
  }
  const found = await resolveMcpServerByBearerOnly(token);
  if (!found) {
    return {
      ok: false,
      response: mcpJsonError(401, {
        error:
          "invalid bearer — supply ADMIN_SECRET (with `X-Mcp-Server: <slug>` header) or the per-MCP-server bearer.",
      }),
    };
  }
  return { ok: true, mcpServerId: found.id };
}

export async function GET(request: Request, ctx: { params: Params }): Promise<Response> {
  const { fileId } = await ctx.params;
  const auth = await resolveAuth(request);
  if (!auth.ok) return auth.response;

  const [row] = await db
    .select({
      id: uploadedFile.id,
      mcpServerId: uploadedFile.mcpServerId,
      name: uploadedFile.name,
      mimeType: uploadedFile.mimeType,
      sizeBytes: uploadedFile.sizeBytes,
      status: uploadedFile.status,
      storageKey: uploadedFile.storageKey,
    })
    .from(uploadedFile)
    .where(eq(uploadedFile.id, fileId))
    .limit(1);

  if (!row || row.mcpServerId !== auth.mcpServerId) {
    // Same 404 surface for "doesn't exist" and "belongs to a different
    // server" so a bearer for server B can't enumerate ids belonging to A.
    return mcpJsonError(404, { error: "file not found" });
  }
  if (row.status !== "ready") {
    return mcpJsonError(409, { error: `file not ready (status: ${row.status})` });
  }

  let stream: Readable;
  try {
    stream = await s3Storage().get(row.storageKey);
  } catch (err) {
    logger.error({ err, storageKey: row.storageKey }, "file download: s3 get failed");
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
