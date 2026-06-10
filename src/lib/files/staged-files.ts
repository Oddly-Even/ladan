/**
 * Service layer for `staged_file` — the generic-byte-storage tier consumed
 * by `ingest_urls`. Pure DB + S3 ops; no MCP scoping, no ingestion state.
 *
 * Lifecycle:
 *   - `createStagedFile` on `POST /api/uploads`.
 *   - `loadStagedFile` on `ingest_urls(<staging-url>)` — a NON-destructive
 *     read. The row is left in place so the same staging URL can be
 *     re-ingested into many servers/sessions (the cross-server file handle).
 *   - `deleteStagedFile` only via the periodic TTL purge
 *     (`cleanupExpiredStagedFiles`), which reclaims rows once expired.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { stagedFile } from "@/lib/db/schema";
import { loadConfig } from "@/lib/config";
import { SUPPORTED_MIME_TYPES, getExtractor } from "./extractors";
import { TABULAR_MIME_TYPES, getTabularKind } from "./tabular";
import { fileContentHash } from "./process-file-ingest";
import { s3Storage, storageKeyForStagedFile } from "./storage";
import { logger } from "@/lib/logger";

export type StagedFileRow = typeof stagedFile.$inferSelect;

export type CreateStagedFileInput = {
  /** Optional explicit UUID. Lets the upload route mint the id ahead of the
   *  S3 PUT so the storage key + DB row align. */
  id?: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  contentHash: Buffer;
  expiresAt: Date;
  /** The staging api_key, when bearer-minted — scopes the HTTP download. */
  mintedByApiKeyId?: string | null;
};

export class StagedUploadError extends Error {
  readonly status: number;
  readonly extra?: Record<string, unknown>;
  constructor(message: string, status: number, extra?: Record<string, unknown>) {
    super(message);
    this.name = "StagedUploadError";
    this.status = status;
    this.extra = extra;
  }
}

export type StagedUploadPublic = {
  id: string;
  url: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  expires_at: string;
};

/**
 * Shared upload helper used by the route handler (`POST /api/uploads`) and
 * the playground server action. Validates MIME + size, S3-puts the bytes,
 * inserts the `staged_file` row, rolls back the S3 object on insert failure.
 *
 * Throws `StagedUploadError` whose `status` maps to an HTTP response code.
 */
export async function performStagedUpload(
  file: File,
  // Absent for the operator-session playground path (no api_key behind it);
  // bearer-minted rows are scoped to their key on HTTP download.
  opts: { mintedByApiKeyId?: string | null } = {},
): Promise<StagedUploadPublic> {
  const cfg = loadConfig();
  const mime = (file.type || "application/octet-stream").toLowerCase();
  const baseMime = mime.split(";")[0]?.trim() ?? "";

  if (!getExtractor(baseMime) && !getTabularKind(baseMime)) {
    throw new StagedUploadError(`unsupported file type: ${mime}`, 415, {
      supported: [...SUPPORTED_MIME_TYPES, ...TABULAR_MIME_TYPES],
    });
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.length === 0) {
    throw new StagedUploadError("empty file", 400);
  }
  if (bytes.length > cfg.MAX_UPLOAD_BYTES) {
    throw new StagedUploadError("file too large", 413, {
      sizeBytes: bytes.length,
      maxBytes: cfg.MAX_UPLOAD_BYTES,
    });
  }

  const id = crypto.randomUUID();
  const storageKey = storageKeyForStagedFile(id, file.name);
  try {
    await s3Storage().put(storageKey, bytes, mime);
  } catch (err) {
    logger.error({ err, storageKey }, "staged upload: s3 put failed");
    throw new StagedUploadError("storage upload failed", 502);
  }

  const expiresAt = new Date(Date.now() + cfg.STAGED_FILE_TTL_HOURS * 60 * 60 * 1000);
  try {
    await createStagedFile({
      id,
      name: file.name,
      mimeType: mime,
      sizeBytes: bytes.length,
      storageKey,
      contentHash: fileContentHash(bytes),
      expiresAt,
      mintedByApiKeyId: opts.mintedByApiKeyId ?? null,
    });
  } catch (err) {
    try {
      await s3Storage().delete(storageKey);
    } catch (cleanupErr) {
      logger.warn({ err: cleanupErr, storageKey }, "staged upload: orphan rollback failed");
    }
    logger.error({ err }, "staged upload: db insert failed");
    throw new StagedUploadError("staged_file insert failed", 500);
  }

  const baseUrl = cfg.PUBLIC_BASE_URL.replace(/\/+$/, "");
  return {
    id,
    url: `${baseUrl}/api/uploads/${id}`,
    name: file.name,
    mime_type: mime,
    size_bytes: bytes.length,
    expires_at: expiresAt.toISOString(),
  };
}

export async function createStagedFile(input: CreateStagedFileInput): Promise<StagedFileRow> {
  const [row] = await db
    .insert(stagedFile)
    .values({
      ...(input.id ? { id: input.id } : {}),
      name: input.name,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      storageKey: input.storageKey,
      contentHash: input.contentHash,
      expiresAt: input.expiresAt,
      mintedByApiKeyId: input.mintedByApiKeyId ?? null,
    })
    .returning();
  if (!row) throw new Error("staged_file insert returned no row");
  return row;
}

export async function loadStagedFile(id: string): Promise<StagedFileRow | null> {
  const [row] = await db.select().from(stagedFile).where(eq(stagedFile.id, id)).limit(1);
  return row ?? null;
}

/**
 * Delete a staged row + its S3 object. Used by `ingest_urls` on consume and
 * by the TTL cleanup job. Best-effort on S3 — an orphan object is bounded
 * and recoverable; a lost DB row is not.
 */
export async function deleteStagedFile(id: string): Promise<{ deleted: boolean }> {
  const [row] = await db
    .delete(stagedFile)
    .where(eq(stagedFile.id, id))
    .returning({ storageKey: stagedFile.storageKey });
  if (!row) return { deleted: false };
  try {
    await s3Storage().delete(row.storageKey);
  } catch (err) {
    console.warn("staged_file s3 delete failed; orphan object left behind", {
      storageKey: row.storageKey,
      err: err instanceof Error ? err.message : String(err),
    });
  }
  return { deleted: true };
}
