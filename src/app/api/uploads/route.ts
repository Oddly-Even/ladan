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
 * Chat hosts POST here, persist the returned `url` against the user's
 * chat attachment, then inject that URL into the LLM context. From the LLM's
 * perspective there's a single ingestion contract — `ingest_urls(url)` —
 * regardless of whether the bytes were already in Ladan's storage
 * (this path) or in the host's own storage (external URL).
 *
 * Auth: an api_key bearer. Chat hosts already hold one to call
 * `/mcp/{slug}` and reuse it here. Staging doesn't bind to any specific
 * MCP server, so any non-revoked api_key — global or restricted — is
 * sufficient.
 */
import { performStagedUpload, StagedUploadError } from "@/lib/files/staged-files";
import { readFormDataBounded } from "@/lib/api/body-limit";
import { resolveApiKey, type ResolvedApiKey } from "@/lib/auth/api-keys";
import { loadConfig } from "@/lib/config";
import { mcpJsonError, mcpOptionsResponse, withMcpCors } from "@/lib/mcp/cors";
import { logger } from "@/lib/logger";
import { recordAudit } from "@/lib/audit/recorder";

// Multipart envelope headroom on top of the file-byte cap.
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;

export const dynamic = "force-dynamic";

const BEARER_PREFIX_LEN = "Bearer ".length;

async function authorizeBearer(authHeader: string): Promise<ResolvedApiKey | null> {
  if (!authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(BEARER_PREFIX_LEN).trim();
  return resolveApiKey(token);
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
  const resolved = await authorizeBearer(authHeader);
  if (!resolved) {
    log.warn({ stage: "auth", reason: "invalid-bearer" }, "/api/uploads rejected: bad bearer");
    return mcpJsonError(401, {
      error: "invalid bearer (api_key required)",
    });
  }
  if (!resolved.surfaces.includes("rest")) {
    log.warn(
      { stage: "auth", reason: "no-rest-surface" },
      "/api/uploads rejected: grant lacks the rest surface",
    );
    return mcpJsonError(403, { error: "this grant's bearer is not valid on the REST surface" });
  }

  // ---- Multipart parse (bounded BEFORE buffering — see body-limit.ts) ----
  const formResult = await readFormDataBounded(
    request,
    loadConfig().MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES,
  );
  if (!formResult.ok) {
    log.warn(
      { stage: "multipart-parse", status: formResult.status, err: formResult.error },
      "/api/uploads multipart read failed",
    );
    return mcpJsonError(formResult.status, { error: formResult.error });
  }
  const form = formResult.value;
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
    const result = await performStagedUpload(fileField, {
      mintedByApiKeyId: resolved.apiKeyId,
    });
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
