/**
 * `GET /api/uploads/[id]` — download staged bytes.
 *
 * Mostly here for parity + ops debug. The production consume path
 * (LLM-driven `ingest_urls`) reads bytes from S3 server-internally via
 * `performMcpUploadFromStaging` — it doesn't go through this HTTP endpoint.
 *
 * Auth: an api_key bearer. Same shape as `POST /api/uploads` — staging
 * is generic across MCP scopes.
 */
import { Readable } from "node:stream";
import { loadStagedFile } from "@/lib/files/staged-files";
import { s3Storage } from "@/lib/files/storage";
import { resolveApiKey, type ResolvedApiKey } from "@/lib/auth/api-keys";
import { mcpJsonError, mcpOptionsResponse, withMcpCors } from "@/lib/mcp/cors";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const BEARER_PREFIX_LEN = "Bearer ".length;

type Params = Promise<{ id: string }>;

async function authorizeBearer(authHeader: string): Promise<ResolvedApiKey | null> {
  if (!authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(BEARER_PREFIX_LEN).trim();
  return resolveApiKey(token);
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
  const resolved = await authorizeBearer(authHeader);
  if (!resolved) {
    return mcpJsonError(401, {
      error: "invalid bearer (api_key required)",
    });
  }
  if (!resolved.surfaces.includes("rest")) {
    return mcpJsonError(403, { error: "this grant's bearer is not valid on the REST surface" });
  }

  const row = await loadStagedFile(id);
  if (!row) {
    return mcpJsonError(404, { error: "staged file not found" });
  }
  // Scope the download to the key that staged the bytes — an unguessable id
  // alone shouldn't be fetch authority for every apiAccess bearer (URLs end
  // up in host logs). 404, not 403: no existence oracle for foreign ids.
  // Rows without a minting key (operator-playground staging) stay open.
  if (row.mintedByApiKeyId && row.mintedByApiKeyId !== resolved.apiKeyId) {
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
