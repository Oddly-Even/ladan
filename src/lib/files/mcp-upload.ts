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
import { mcpServer, serviceChannel, uploadedFile } from "@/lib/db/schema";
import { loadDefaultEmbeddingModel } from "@/lib/providers/embedding-models";
import { loadDefaultTranscriptionModel } from "@/lib/providers/transcription-models";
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
import { isFileIntakeToolKind } from "@/lib/mcp/tools/capabilities";
import { logger } from "@/lib/logger";

/** The materialized file-intake tool config — the upload path's source of truth. */
type MaterializedIngestConfig = Extract<MaterializedToolConfig, { kind: "ingest_url" }>;

/**
 * The upload surface's identity, straight from the calling tool's context:
 * `id` is `ToolContext.mcpServerId` — an `mcp_server` row id on template
 * surfaces, or the `service_channel` id on a published service's derived
 * runtime endpoint (which has NO `mcp_server` row). It is the scoping key the
 * session file tools authorize on (`uploaded_file.mcp_server_id`), so the
 * upload must be keyed by it, never re-derived from the slug — a runtime
 * channel's slug is the SERVICE slug and matches no row at all.
 */
export type McpUploadTarget = {
  id: string;
  /** Diagnostic label for errors/logs (server slug, or the service slug on runtime channels). */
  slug: string;
};

/** The intake fields the pipeline consumes, template-materialized or runtime-derived. */
type IntakeConfig = {
  embeddingModelId?: string | null;
  transcriptionModelId?: string | null;
  maxFilesPerSession?: number | null;
  fileTtlHours?: number | null;
};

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
 * accepts uploads, with zero coupling to specific template ids. Reads the
 * config off the same defs the MCP surface advertises
 * (`materializeServerToolConfigs`), so the "accepts uploads" answer can't
 * drift from the `ingest` tool the server actually exposes.
 *
 * Throws `McpUploadError` (409) when the server exposes no intake tool, or when
 * the intake tool is misconfigured (no embedding model).
 */
async function resolveIntakeConfig(
  slug: string,
  server: {
    id: string;
    templateId: string;
    parameterValues: Record<string, unknown> | null;
  },
): Promise<MaterializedIngestConfig> {
  let configs: MaterializedToolConfig[];
  try {
    configs = await materializeServerToolConfigs({
      id: server.id,
      templateId: server.templateId,
      parameterValues: server.parameterValues,
    });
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
  target: McpUploadTarget,
  sessionId: string | undefined,
  file: File,
  opts: { transcriptionModelId?: string } = {},
): Promise<McpUploadResult> {
  const bytes = Buffer.from(await file.arrayBuffer());
  const mime = (file.type || "application/octet-stream").toLowerCase();
  return persistMcpUpload({
    target,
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
  target: McpUploadTarget,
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
    target,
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
  target: McpUploadTarget,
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
    target,
    sessionId,
    bytes: fetched.bytes,
    mime: fetched.mimeType,
    filename: fetched.filename,
    transcriptionModelId: opts.transcriptionModelId,
  });
}

async function persistMcpUpload(input: {
  target: McpUploadTarget;
  sessionId: string | undefined;
  bytes: Buffer;
  mime: string;
  filename: string;
  /**
   * The request-effective transcription model from the CALLING tool's
   * materialized config (the server's pinned parameter, or the grant chat
   * surface's per-grant override). Takes precedence over the grant-less
   * `resolveIntakeConfig` lookup below, so the upload can't drift from the
   * tool surface the caller actually saw.
   */
  transcriptionModelId?: string;
}): Promise<McpUploadResult> {
  const { target, sessionId, bytes, filename } = input;
  const { slug } = target;
  const mime = input.mime.toLowerCase();
  const hostScoped = !sessionId;
  // 1. Resolve the surface by the caller's scoping id. A template server has
  //    an `mcp_server` row; a published service channel's derived runtime
  //    endpoint has a `service_channel` row instead (its slug is the SERVICE
  //    slug and matches no server row — the pre-pivot slug lookup 404'd every
  //    runtime-channel ingest).
  const [server] = await db
    .select({
      id: mcpServer.id,
      templateId: mcpServer.templateId,
      parameterValues: mcpServer.parameterValues,
    })
    .from(mcpServer)
    .where(eq(mcpServer.id, target.id))
    .limit(1);
  let intake: IntakeConfig;
  if (server) {
    // 1b. Derive the upload capability + pipeline config from the server's
    //     materialized tools (not a template-id allowlist). Throws 409 if the
    //     server exposes no file-intake tool or it's misconfigured.
    intake = await resolveIntakeConfig(slug, server);
  } else {
    // 1c. Runtime surface: mirror `runtimeToolDefs`' intake gating — the file
    //     workbench exists only when a deployment-default embedding model is
    //     registered; transcription follows the deployment default. TTL/cap
    //     fall back to the pipeline defaults below, same as a template that
    //     leaves them unset.
    const [channel] = await db
      .select({ id: serviceChannel.id })
      .from(serviceChannel)
      .where(eq(serviceChannel.id, target.id))
      .limit(1);
    if (!channel) {
      throw new McpUploadError(`MCP server ${slug} not found`, 404);
    }
    const [embedding, transcription] = await Promise.all([
      loadDefaultEmbeddingModel(),
      loadDefaultTranscriptionModel(),
    ]);
    if (!embedding) {
      throw new McpUploadError(
        `MCP server ${slug} file intake is misconfigured (no embedding model)`,
        409,
      );
    }
    intake = {
      embeddingModelId: embedding.id,
      ...(transcription ? { transcriptionModelId: transcription.id } : {}),
    };
  }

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
          eq(uploadedFile.mcpServerId, target.id),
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
  const storageKey = storageKeyForMcpFile(target.id, sessionId ?? "_host", fileId, filename);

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
      mcpServerId: target.id,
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
