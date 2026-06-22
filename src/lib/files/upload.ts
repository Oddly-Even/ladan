/**
 * Shared upload pipeline used by both the REST endpoint (admin bearer) and
 * the server action (session cookie). Extracted so the two entry points
 * don't drift on validation, S3-then-DB ordering, rollback semantics, or
 * the queued response shape.
 *
 * Throws `UploadError` with an HTTP-friendly `status` for the REST handler
 * to map back into a `NextResponse.json(...)`. The server action re-throws
 * — `Error.message` is what the toast surfaces in the dialog.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection } from "@/lib/db/schema";
import type { AuthorityTier } from "@/lib/authority/tiers";
import type { SensitivityLevel } from "@/lib/confidentiality/levels";
import { loadConfig } from "@/lib/config";
import { s3Storage, storageKeyForFile } from "./storage";
import {
  createUploadedFile,
  deleteUploadedFile,
  loadUploadedFileByExternalId,
  type UploadedFileRow,
} from "./uploaded-files";
import { enqueueFileIngest } from "@/lib/queue/file-ingest-queue";
import { SUPPORTED_MIME_TYPES, getExtractor } from "./extractors";
import { TABULAR_MIME_TYPES, getTabularKind } from "./tabular";
import { fileContentHash } from "./process-file-ingest";
import { logger } from "@/lib/logger";

export class UploadError extends Error {
  readonly status: number;
  readonly extra?: Record<string, unknown>;
  constructor(message: string, status: number, extra?: Record<string, unknown>) {
    super(message);
    this.name = "UploadError";
    this.status = status;
    this.extra = extra;
  }
}

export type UploadResult = Pick<
  UploadedFileRow,
  "id" | "name" | "mimeType" | "sizeBytes" | "status" | "createdAt"
> & {
  /**
   * `unchanged` ⇔ a push re-sent identical bytes for an existing
   * `externalId` — nothing was written and no re-ingest was queued
   * (the file counterpart of the JSON path's `status: unchanged`).
   */
  kind: "accepted" | "unchanged";
  externalId: string | null;
};

/**
 * Side effects: PUT to S3 → INSERT `uploaded_file` → enqueue ingest job.
 * If the DB insert fails the S3 object is best-effort cleaned up; if cleanup
 * fails an orphan object remains (bounded, recoverable via bucket lifecycle).
 *
 * With `opts.externalId` (binary push path) the upload becomes an upsert on
 * `(dataSourceId, externalId)`: identical bytes are a true no-op; changed
 * bytes replace the previous file (delete first — the partial unique index
 * forbids two rows with the same identity — then insert + re-ingest).
 */
export async function performUpload(
  collectionSlug: string,
  file: File,
  opts: {
    dataSourceId?: string;
    externalId?: string;
    linkedFromUrl?: string;
    authorityTier?: AuthorityTier;
    sensitivity?: SensitivityLevel;
  } = {},
): Promise<UploadResult> {
  const [col] = await db
    .select({ id: collection.id, embeddingModelId: collection.embeddingModelId })
    .from(collection)
    .where(eq(collection.slug, collectionSlug))
    .limit(1);
  if (!col) {
    throw new UploadError(`collection ${collectionSlug} not found`, 404);
  }

  const mime = (file.type || "application/octet-stream").toLowerCase();
  // Tabular files (csv/xlsx) are collection-owned too: the ingest worker
  // routes them to the tabular path (schema + samples, no chunks/embeddings)
  // and the collection-scoped dataset tools serve them.
  if (!getExtractor(mime) && !getTabularKind(mime)) {
    throw new UploadError(`unsupported file type: ${mime}`, 415, {
      supported: [...SUPPORTED_MIME_TYPES, ...TABULAR_MIME_TYPES],
    });
  }

  const maxBytes = loadConfig().MAX_UPLOAD_BYTES;
  if (file.size > maxBytes) {
    throw new UploadError("file too large", 413, { sizeBytes: file.size, maxBytes });
  }
  if (file.size === 0) {
    throw new UploadError("empty file", 400);
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  const contentHash = fileContentHash(bytes);

  // Binary-push upsert: an externalId names an existing file in this source.
  // Identical bytes → no-op (skip S3, skip insert, skip re-ingest); changed
  // bytes → replace the old row before inserting the new one.
  let replacing: UploadedFileRow | null = null;
  if (opts.dataSourceId && opts.externalId) {
    replacing = await loadUploadedFileByExternalId(opts.dataSourceId, opts.externalId);
    if (replacing?.contentHash?.equals(contentHash)) {
      return {
        id: replacing.id,
        name: replacing.name,
        mimeType: replacing.mimeType,
        sizeBytes: replacing.sizeBytes,
        status: replacing.status,
        createdAt: replacing.createdAt,
        kind: "unchanged",
        externalId: replacing.externalId,
      };
    }
  }

  // Pre-mint the file id so the S3 storage key + the DB row stay aligned.
  const fileId = crypto.randomUUID();
  const storageKey = storageKeyForFile(col.id, fileId, file.name);

  try {
    await s3Storage().put(storageKey, bytes, mime);
  } catch (err) {
    logger.error({ err, storageKey }, "s3 upload failed");
    throw new UploadError("storage upload failed", 502, {
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // Delete-then-insert (not update-in-place): the old row's chunks, S3 object,
  // and manual_upload source_document must all go, and deleteUploadedFile
  // already owns that teardown. The unique index forbids inserting first.
  if (replacing) {
    await deleteUploadedFile(replacing.id);
  }

  let row: UploadedFileRow;
  try {
    row = await createUploadedFile({
      id: fileId,
      collectionId: col.id,
      dataSourceId: opts.dataSourceId,
      externalId: opts.externalId,
      linkedFromUrl: opts.linkedFromUrl,
      name: file.name,
      mimeType: mime,
      sizeBytes: file.size,
      embeddingModelId: col.embeddingModelId,
      storageKey,
      contentHash,
      authorityTier: opts.authorityTier,
      sensitivity: opts.sensitivity,
    });
  } catch (err) {
    try {
      await s3Storage().delete(storageKey);
    } catch (cleanupErr) {
      logger.warn(
        { err: cleanupErr, storageKey },
        "failed to clean up orphan s3 object after insert failure",
      );
    }
    throw err;
  }

  await enqueueFileIngest(row.id);
  return {
    id: row.id,
    name: row.name,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    status: row.status,
    createdAt: row.createdAt,
    kind: "accepted",
    externalId: row.externalId,
  };
}
