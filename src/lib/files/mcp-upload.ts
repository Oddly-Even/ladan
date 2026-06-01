/**
 * Upload pipeline for the `file-workbench` MCP template's REST endpoint.
 * Mirrors `performUpload` in `./upload.ts` but binds the file row to an MCP
 * server + session rather than a Collection, and stamps an `expires_at` so
 * the cleanup job (Phase 4) can purge stale rows automatically.
 *
 * Authorization model:
 *   - The bearer token gates the route (verified in route.ts before this
 *     function runs).
 *   - The `Mcp-Session-Id` header is a client-supplied opaque scoping label
 *     — REQUIRED on every request to this endpoint. The host's chat backend
 *     injects it derived from the chat session's public token. See memory:
 *     project-mcp-session-header.
 *   - Cross-server / cross-session reads of uploaded files happen via tool
 *     calls in later phases — they re-check `(mcp_server_id, mcp_session_id)`
 *     server-side.
 */
import { eq, and, gt, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mcpServer, uploadedFile } from "@/lib/db/schema";
import { buildFileRef } from "@/lib/mcp/tools/file-workbench/file-ref";
import { s3GetBuffer, s3Storage, storageKeyForMcpFile } from "./storage";
import { createMcpUploadedFile, type UploadedFileRow } from "./uploaded-files";
import { enqueueFileIngest } from "@/lib/queue/file-ingest-queue";
import { loadConfig } from "@/lib/config";
import { SUPPORTED_MIME_TYPES, getExtractor } from "./extractors";
import { TABULAR_MIME_TYPES, getTabularKind } from "./tabular";
import { fileContentHash } from "./process-file-ingest";
import { fetchFileFromUrl, UrlIngestError } from "./url-ingest";
import { deleteStagedFile, loadStagedFile } from "./staged-files";
import { logger } from "@/lib/logger";

export class McpUploadError extends Error {
  readonly status: number;
  readonly extra?: Record<string, unknown>;
  constructor(message: string, status: number, extra?: Record<string, unknown>) {
    super(message);
    this.name = "McpUploadError";
    this.status = status;
    this.extra = extra;
  }
}

export const FILE_WORKBENCH_TEMPLATE_ID = "file-workbench";
export const AUDIO_TRANSCRIPTION_TEMPLATE_ID = "audio-transcription";

/**
 * Templates whose servers accept chat-scoped file uploads through this
 * endpoint. Both file-workbench and audio-transcription carry an
 * `embedding_model_id` parameter (transcripts are chunked + embedded so qa
 * works) and the same session/TTL semantics, so they share this upload path.
 */
const FILE_UPLOAD_TEMPLATE_IDS = new Set<string>([
  FILE_WORKBENCH_TEMPLATE_ID,
  AUDIO_TRANSCRIPTION_TEMPLATE_ID,
]);

/**
 * Parameter shape carried in `mcp_server.parameter_values` for a
 * file-workbench server. Parsed defensively per upload — defaults are
 * applied here in case an older row predates a parameter addition.
 */
type FileWorkbenchParams = {
  embedding_model_id: string;
  /** Audio-transcription servers only; the audio extractor requires it. */
  transcription_model_id?: string;
  file_ttl_hours?: number;
  max_files_per_session?: number;
};

function readParams(parameterValues: Record<string, unknown> | null): FileWorkbenchParams {
  const p = (parameterValues ?? {}) as Record<string, unknown>;
  const embedding_model_id = typeof p.embedding_model_id === "string" ? p.embedding_model_id : "";
  if (!embedding_model_id) {
    throw new McpUploadError("file-workbench server missing embedding_model_id parameter", 409);
  }
  return {
    embedding_model_id,
    transcription_model_id:
      typeof p.transcription_model_id === "string" ? p.transcription_model_id : undefined,
    file_ttl_hours: typeof p.file_ttl_hours === "number" ? p.file_ttl_hours : 24,
    max_files_per_session:
      typeof p.max_files_per_session === "number" ? p.max_files_per_session : 20,
  };
}

export type McpUploadResult = {
  /**
   * Composite `{name}#{uuid}` — the canonical reference passed to qa /
   * summarize / delete_file. The LLM consumes this verbatim.
   */
  file_id: string;
  status: UploadedFileRow["status"];
  name: string;
  mime_type: string;
  size_bytes: number;
  /** ISO timestamp for session-scoped uploads; `null` for host-scoped (permanent). */
  expires_at: string | null;
};

/**
 * Body of POST /api/mcp/{slug}/files. `sessionId` chooses the scoping:
 *   - present ⇒ session-scoped, ephemeral (TTL from template params)
 *   - undefined ⇒ host-scoped, permanent (storage-less hosts persist the URL
 *     and reference the file across many chat sessions)
 *
 * Throws `McpUploadError` whose `status` maps directly to an HTTP response code.
 */
export async function performMcpUpload(
  slug: string,
  sessionId: string | undefined,
  file: File,
): Promise<McpUploadResult> {
  const bytes = Buffer.from(await file.arrayBuffer());
  const mime = (file.type || "application/octet-stream").toLowerCase();
  return persistMcpUpload({ slug, sessionId, bytes, mime, filename: file.name });
}

/**
 * Staging-tier sibling of `performMcpUpload`. Reads bytes from a pre-staged
 * `staged_file` row + S3 object, copies them into the MCP-scoped layer, then
 * one-shot-deletes the staging row. Called from `ingest_urls` when the LLM
 * hands us a self-URL pointing at `/api/uploads/<id>`.
 *
 * The staged row carries the original MIME + filename, so this function
 * doesn't re-validate via `fetchFileFromUrl`'s heuristics — the shared
 * `persistMcpUpload` tail still re-checks MIME against the extractor
 * registry and re-checks size against `MAX_UPLOAD_BYTES`.
 */
export async function performMcpUploadFromStaging(
  slug: string,
  sessionId: string | undefined,
  stagedId: string,
): Promise<McpUploadResult> {
  const staged = await loadStagedFile(stagedId);
  if (!staged) {
    throw new McpUploadError(`staged file ${stagedId} not found or expired`, 404);
  }
  let bytes: Buffer;
  try {
    bytes = await s3GetBuffer(staged.storageKey);
  } catch (err) {
    logger.error(
      { err, stagedId, storageKey: staged.storageKey },
      "staged-file consume: s3 read failed",
    );
    throw new McpUploadError("staged storage read failed", 502);
  }
  const result = await persistMcpUpload({
    slug,
    sessionId,
    bytes,
    mime: staged.mimeType,
    filename: staged.name,
  });
  // One-shot consume: drop the staged row + S3 object. Best-effort — an
  // orphan staging object is bounded (TTL purge catches it eventually).
  await deleteStagedFile(stagedId).catch((err) => {
    logger.warn({ stagedId, err }, "post-consume staged_file delete failed");
  });
  return result;
}

/**
 * URL-driven sibling of `performMcpUpload`. The MCP `ingest_urls` tool
 * goes through here for *external* URLs. Fetch + SSRF live in
 * `fetchFileFromUrl`; this function shares the validation + persistence
 * tail with `performMcpUpload`. `sessionId` is undefined when the template
 * has `skip_session_check` enabled — files persist as host-scoped.
 */
export async function performMcpUploadFromUrl(
  slug: string,
  sessionId: string | undefined,
  url: string,
  opts: { filename?: string } = {},
): Promise<McpUploadResult> {
  let fetched;
  try {
    fetched = await fetchFileFromUrl(url, { filenameHint: opts.filename });
  } catch (err) {
    if (err instanceof UrlIngestError) {
      throw new McpUploadError(err.message, err.status);
    }
    throw err;
  }
  return persistMcpUpload({
    slug,
    sessionId,
    bytes: fetched.bytes,
    mime: fetched.mimeType,
    filename: fetched.filename,
  });
}

async function persistMcpUpload(input: {
  slug: string;
  sessionId: string | undefined;
  bytes: Buffer;
  mime: string;
  filename: string;
}): Promise<McpUploadResult> {
  const { slug, sessionId, bytes, filename } = input;
  const mime = input.mime.toLowerCase();
  const hostScoped = !sessionId;
  // 1. Resolve server + assert template binding.
  const [server] = await db
    .select({
      id: mcpServer.id,
      templateId: mcpServer.templateId,
      parameterValues: mcpServer.parameterValues,
    })
    .from(mcpServer)
    .where(eq(mcpServer.slug, slug))
    .limit(1);
  if (!server) {
    throw new McpUploadError(`MCP server ${slug} not found`, 404);
  }
  if (!server.templateId || !FILE_UPLOAD_TEMPLATE_IDS.has(server.templateId)) {
    throw new McpUploadError(
      `MCP server ${slug} does not accept file uploads (template: ${server.templateId ?? "freeform"})`,
      409,
    );
  }

  const params = readParams(server.parameterValues);

  // 2. Validate MIME + size. Accept either a text-extractor MIME (chunk +
  //    embed pipeline) OR a tabular MIME (SQL-backed inspect/query path).
  if (!getExtractor(mime) && !getTabularKind(mime)) {
    throw new McpUploadError(`unsupported file type: ${mime}`, 415, {
      supported: [...SUPPORTED_MIME_TYPES, ...TABULAR_MIME_TYPES],
    });
  }
  // Audio → transcription is exclusive to the audio-transcription template.
  // file-workbench handles documents + tables only; rejecting audio here keeps
  // the (per-minute, provider-billed) transcription path from running under a
  // server that was never set up for it.
  if (mime.startsWith("audio/") && server.templateId !== AUDIO_TRANSCRIPTION_TEMPLATE_ID) {
    throw new McpUploadError(
      `MCP server ${slug} does not accept audio uploads — use an audio-transcription template server`,
      415,
      {
        supported: [...SUPPORTED_MIME_TYPES, ...TABULAR_MIME_TYPES].filter(
          (m) => !m.startsWith("audio/"),
        ),
      },
    );
  }
  const maxBytes = loadConfig().MAX_UPLOAD_BYTES;
  if (bytes.length > maxBytes) {
    throw new McpUploadError("file too large", 413, { sizeBytes: bytes.length, maxBytes });
  }
  if (bytes.length === 0) {
    throw new McpUploadError("empty file", 400);
  }

  // 3. Enforce per-session cap (only for session-scoped uploads; host-scoped
  //    uploads bypass the cap — operators manage retention manually).
  if (!hostScoped) {
    const cap = params.max_files_per_session ?? 20;
    const [countRow] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(uploadedFile)
      .where(
        and(
          eq(uploadedFile.mcpServerId, server.id),
          eq(uploadedFile.mcpSessionId, sessionId!),
          gt(uploadedFile.expiresAt, new Date()),
        ),
      );
    if (countRow && countRow.n >= cap) {
      throw new McpUploadError(
        `max ${cap} concurrent files per session reached; delete some before uploading more`,
        429,
      );
    }
  }

  // 4. S3 upload (pre-mint file id so the storage key + DB row align).
  const fileId = crypto.randomUUID();
  const storageKey = storageKeyForMcpFile(server.id, sessionId ?? "_host", fileId, filename);

  try {
    await s3Storage().put(storageKey, bytes, mime);
  } catch (err) {
    logger.error({ err, storageKey }, "mcp upload: s3 put failed");
    throw new McpUploadError("storage upload failed", 502, {
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 5. DB insert + enqueue ingest. Roll back the S3 object on insert failure.
  const ttlHours = params.file_ttl_hours ?? 24;
  const expiresAt = hostScoped ? null : new Date(Date.now() + ttlHours * 60 * 60 * 1000);
  const contentHash = fileContentHash(bytes);

  let row: UploadedFileRow;
  try {
    row = await createMcpUploadedFile({
      id: fileId,
      mcpServerId: server.id,
      mcpSessionId: sessionId,
      name: filename,
      mimeType: mime,
      sizeBytes: bytes.length,
      embeddingModelId: params.embedding_model_id,
      transcriptionModelId: params.transcription_model_id ?? null,
      storageKey,
      contentHash,
      expiresAt,
    });
  } catch (err) {
    try {
      await s3Storage().delete(storageKey);
    } catch (cleanupErr) {
      logger.warn(
        { err: cleanupErr, storageKey },
        "mcp upload: orphan s3 object after insert failure",
      );
    }
    throw err;
  }

  await enqueueFileIngest(row.id);

  return {
    file_id: buildFileRef(row.id, row.name),
    status: row.status,
    name: row.name,
    mime_type: row.mimeType,
    size_bytes: row.sizeBytes,
    expires_at: expiresAt ? expiresAt.toISOString() : null,
  };
}
