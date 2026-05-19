/**
 * `POST /api/uploads` — generic byte-staging endpoint.
 *
 * Lands bytes in a transient `staged_file` row + S3 object under the
 * `staged/` prefix. No MCP server / session scope at this layer — staging
 * is just "bytes by id, with a TTL." The LLM-driven `ingest_urls` MCP tool
 * recognizes the returned URL as a self-URL, reads the bytes server-side,
 * and copies them into a real MCP-scoped `uploaded_file` (one-shot consume:
 * the staged row + S3 object are deleted as part of ingest).
 *
 * Hosts (e.g. eneo) POST here, persist the returned `url` against the user's
 * chat attachment, then inject that URL into the LLM context. From the LLM's
 * perspective there's a single ingestion contract — `ingest_urls(url)` —
 * regardless of whether the bytes were already in eneo-knowledge's storage
 * (this path) or in the host's own storage (external URL).
 *
 * Auth: ANY known bearer. We accept `ADMIN_SECRET` (operator/curl path)
 * OR any per-MCP-server bearer (the more common case — hosts like eneo
 * already hold a server bearer to call `/mcp/{slug}`, so reusing it here
 * spares them a second secret). Staging doesn't bind to any server, so
 * which MCP-server bearer was presented is irrelevant beyond auth.
 */
import { matchesAdminBearer } from "@/lib/auth/admin-guard";
import { performStagedUpload, StagedUploadError } from "@/lib/files/staged-files";
import { resolveMcpServerByBearerOnly } from "@/lib/mcp/mcp-servers";
import { mcpJsonError, mcpOptionsResponse, withMcpCors } from "@/lib/mcp/cors";
import { logger } from "@/lib/logger";
import { recordAudit } from "@/lib/audit/recorder";

export const dynamic = "force-dynamic";

const BEARER_PREFIX_LEN = "Bearer ".length;

/** Accept admin bearer OR any per-MCP-server bearer. */
async function authorizeBearer(authHeader: string): Promise<boolean> {
  if (!authHeader.startsWith("Bearer ")) return false;
  const token = authHeader.slice(BEARER_PREFIX_LEN).trim();
  if (matchesAdminBearer(token)) return true;
  return (await resolveMcpServerByBearerOnly(token)) !== null;
}

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

export async function POST(request: Request): Promise<Response> {
  const log = logger.child({
    route: "POST /api/uploads",
    contentType: request.headers.get("content-type") ?? null,
    contentLength: request.headers.get("content-length") ?? null,
  });

  // ---- Auth ----
  const authHeader = request.headers.get("authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    log.warn({ stage: "auth", reason: "missing-bearer" }, "/api/uploads rejected: no bearer");
    return mcpJsonError(401, { error: "missing bearer" });
  }
  if (!(await authorizeBearer(authHeader))) {
    log.warn({ stage: "auth", reason: "invalid-bearer" }, "/api/uploads rejected: bad bearer");
    return mcpJsonError(401, {
      error: "invalid bearer (admin or per-MCP-server bearer required)",
    });
  }

  // ---- Multipart parse ----
  let form: FormData;
  try {
    form = await request.formData();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.warn({ stage: "multipart-parse", err: message }, "/api/uploads multipart parse failed");
    return mcpJsonError(400, { error: `invalid multipart/form-data: ${message}` });
  }
  const fileField = form.get("file");
  if (!(fileField instanceof File)) {
    log.warn(
      { stage: "field-validation", reason: "missing-file-field" },
      "/api/uploads missing file",
    );
    return mcpJsonError(400, { error: "missing `file` form field (multipart/form-data)" });
  }

  // ---- Stage ----
  const startedAt = Date.now();
  try {
    const result = await performStagedUpload(fileField);
    log.info(
      { stage: "complete", id: result.id, sizeBytes: result.size_bytes },
      "/api/uploads accepted",
    );
    await recordAudit({
      action: "file.upload.accept",
      actorKind: "system",
      actorRef: "uploads-api",
      targetType: "staged_file",
      targetId: result.id,
      params: {
        fileName: fileField.name,
        size: fileField.size,
        mimeType: fileField.type,
      },
      result: "ok",
      latencyMs: Date.now() - startedAt,
    });
    return withMcpCors(
      new Response(JSON.stringify(result), {
        status: 202,
        headers: { "content-type": "application/json" },
      }),
    );
  } catch (err) {
    if (err instanceof StagedUploadError) {
      log.warn(
        { stage: "perform-staged-upload", status: err.status, err: err.message },
        "/api/uploads rejected by performStagedUpload",
      );
      await recordAudit({
        action: "file.upload.accept",
        actorKind: "system",
        actorRef: "uploads-api",
        targetType: "staged_file",
        params: {
          fileName: fileField.name,
          size: fileField.size,
          mimeType: fileField.type,
        },
        result: "error",
        errorMessage: err.message.slice(0, 1000),
        latencyMs: Date.now() - startedAt,
      });
      return mcpJsonError(err.status, { error: err.message, ...(err.extra ?? {}) });
    }
    log.error({ stage: "perform-staged-upload", err }, "/api/uploads unhandled error");
    throw err;
  }
}
