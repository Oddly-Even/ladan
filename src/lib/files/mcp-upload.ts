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
import { buildFileRef } from "@/lib/mcp/tools/session-files/file-ref";
import { s3GetBuffer, s3Storage, storageKeyForMcpFile } from "./storage";
import { createMcpUploadedFile, type UploadedFileRow } from "./uploaded-files";
import { enqueueFileIngest } from "@/lib/queue/file-ingest-queue";
import { loadConfig } from "@/lib/config";
import { SUPPORTED_MIME_TYPES, getExtractor } from "./extractors";
import { TABULAR_MIME_TYPES, getTabularKind } from "./tabular";
import { fileContentHash } from "./process-file-ingest";
import { fetchFileFromUrl, UrlIngestError } from "./url-ingest";
import { loadStagedFile } from "./staged-files";
import {
  materializeServerToolConfigs,
  type MaterializedToolConfig,
} from "@/lib/mcp/templates/materialize";
import { materializeUniversalServerToolConfigs } from "@/lib/mcp/templates/universal";
import { isFileIntakeToolKind } from "@/lib/mcp/tools/capabilities";
import { logger } from "@/lib/logger";

/** The materialized file-intake tool config — the upload path's source of truth. */
type MaterializedIngestConfig = Extract<MaterializedToolConfig, { kind: "ingest_url" }>;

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

/**
 * Resolve the server's file-intake config from its MATERIALIZED tools — the
 * single source of truth for "does this server accept uploads" and which
 * models/TTL/cap the pipeline uses. Replaces the old template-id allowlist:
 * any server that emits the intake kind (with a resolved embedding model) now
 * accepts uploads, with zero coupling to specific template ids.
 *
 * Two materialization sources, mirroring `toolsForMcpServer`'s branches:
 *   - template-backed rows → `materializeServerToolConfigs`
 *   - `kind='universal'` rows → `materializeUniversalServerToolConfigs`
 * Both feed the same intake-tool lookup below, so a universal endpoint's
 * "accepts uploads" answer can't drift from the `ingest` tool it advertises.
 *
 * Throws `McpUploadError` (409) when the server exposes no intake tool, or when
 * the intake tool is misconfigured (no embedding model).
 */
async function resolveIntakeConfig(
  slug: string,
  server: {
    id: string;
    kind: string;
    templateId: string | null;
    embeddingModelId: string | null;
    parameterValues: Record<string, unknown> | null;
  },
): Promise<MaterializedIngestConfig> {
  let configs: MaterializedToolConfig[];
  try {
    if (server.templateId) {
      configs = await materializeServerToolConfigs({
        id: server.id,
        templateId: server.templateId,
        parameterValues: server.parameterValues,
      });
    } else if (server.kind === "universal" && server.embeddingModelId) {
      // Universal endpoints are template-less but expose the file workbench
      // (incl. ingest) over their embedding model's collections — read the
      // intake config off the same defs the MCP surface advertises.
      configs = await materializeUniversalServerToolConfigs(server.embeddingModelId);
    } else {
      // Freeform servers have nothing to materialize → no uploads.
      throw new McpUploadError(`MCP server ${slug} does not accept file uploads`, 409);
    }
  } catch (err) {
    if (err instanceof McpUploadError) throw err;
    // A server whose tools can't be materialized cannot accept an upload — from
    // the client's view that's "does not accept file uploads" (409), not a
    // server fault. Log the cause for diagnosability.
    logger.warn({ err, slug }, "mcp upload: tool materialization failed; rejecting upload");
    throw new McpUploadError(`MCP server ${slug} does not accept file uploads`, 409);
  }
  const intake = configs.find(
    // The file-intake capability set currently contains exactly this kind
    // (`capabilities.ts`); the kind equality both classifies and narrows.
    (c): c is MaterializedIngestConfig => c.kind === "ingest_url",
  );
  if (!intake || !isFileIntakeToolKind(intake.kind)) {
    throw new McpUploadError(`MCP server ${slug} does not accept file uploads`, 409);
  }
  if (!intake.embeddingModelId) {
    throw new McpUploadError(
      `MCP server ${slug} file intake is misconfigured (no embedding model)`,
      409,
    );
  }
  return intake;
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
 * File-object upload into MCP scope (tests + future direct callers — the
 * production entry points are the `ingest_urls` tool's staging/URL siblings
 * below). `sessionId` chooses the scoping:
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
  opts: { transcriptionModelId?: string } = {},
): Promise<McpUploadResult> {
  const bytes = Buffer.from(await file.arrayBuffer());
  const mime = (file.type || "application/octet-stream").toLowerCase();
  return persistMcpUpload({
    slug,
    sessionId,
    bytes,
    mime,
    filename: file.name,
    transcriptionModelId: opts.transcriptionModelId,
  });
}

/**
 * Staging-tier sibling of `performMcpUpload`. Reads bytes from a pre-staged
 * `staged_file` row + S3 object and copies them into the MCP-scoped layer.
 * Called from `ingest_urls` when the LLM hands us a self-URL pointing at
 * `/api/uploads/<id>`. The staged row is left in place (re-ingestable until
 * its TTL purge), not consumed.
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
  opts: { transcriptionModelId?: string } = {},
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
    transcriptionModelId: opts.transcriptionModelId,
  });
  // Non-destructive: leave the staged row + S3 object in place so the same
  // staging URL can be re-ingested (e.g. into another collection/server) until
  // it expires. The TTL purge (`STAGED_FILE_TTL_HOURS`) reclaims it.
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
  opts: { filename?: string; headers?: Record<string, string>; transcriptionModelId?: string } = {},
): Promise<McpUploadResult> {
  let fetched;
  try {
    fetched = await fetchFileFromUrl(url, {
      filenameHint: opts.filename,
      ...(opts.headers ? { headers: opts.headers } : {}),
    });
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
    transcriptionModelId: opts.transcriptionModelId,
  });
}

async function persistMcpUpload(input: {
  slug: string;
  sessionId: string | undefined;
  bytes: Buffer;
  mime: string;
  filename: string;
  /**
   * The request-effective transcription model from the CALLING tool's
   * materialized config (per-grant override on universal endpoints, pinned
   * param on template servers). Takes precedence over the grant-less
   * `resolveIntakeConfig` lookup below, so the upload can't drift from the
   * tool surface the caller actually saw.
   */
  transcriptionModelId?: string;
}): Promise<McpUploadResult> {
  const { slug, sessionId, bytes, filename } = input;
  const mime = input.mime.toLowerCase();
  const hostScoped = !sessionId;
  // 1. Resolve server + assert template binding.
  const [server] = await db
    .select({
      id: mcpServer.id,
      kind: mcpServer.kind,
      templateId: mcpServer.templateId,
      embeddingModelId: mcpServer.embeddingModelId,
      parameterValues: mcpServer.parameterValues,
    })
    .from(mcpServer)
    .where(eq(mcpServer.slug, slug))
    .limit(1);
  if (!server) {
    throw new McpUploadError(`MCP server ${slug} not found`, 404);
  }
  // 1b. Derive the upload capability + pipeline config from the server's
  //     materialized tools (not a template-id allowlist). Throws 409 if the
  //     server exposes no file-intake tool or it's misconfigured.
  const intake = await resolveIntakeConfig(slug, server);

  // 2. Validate MIME + size. Accept either a text-extractor MIME (chunk +
  //    embed pipeline) OR a tabular MIME (SQL-backed inspect/query path).
  if (!getExtractor(mime) && !getTabularKind(mime)) {
    throw new McpUploadError(`unsupported file type: ${mime}`, 415, {
      supported: [...SUPPORTED_MIME_TYPES, ...TABULAR_MIME_TYPES],
    });
  }
  // Audio → transcription is gated on the intake tool carrying a transcription
  // model (the derive-from-tools equivalent of the old template-id check). This
  // keeps the per-minute, provider-billed transcription path off servers that
  // were never set up for it.
  const effectiveTranscriptionModelId = input.transcriptionModelId ?? intake.transcriptionModelId;
  if (mime.startsWith("audio/") && !effectiveTranscriptionModelId) {
    throw new McpUploadError(
      `MCP server ${slug} does not accept audio uploads — its file intake has no transcription model`,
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
    const cap = intake.maxFilesPerSession ?? 20;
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
  const ttlHours = intake.fileTtlHours ?? 24;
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
      embeddingModelId: intake.embeddingModelId!,
      transcriptionModelId: effectiveTranscriptionModelId ?? null,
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
