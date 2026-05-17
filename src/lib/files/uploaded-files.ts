/**
 * Service layer for `uploaded_file`. Pure DB operations + S3 object
 * cleanup on delete. Upload (multipart parse + S3 put + insert) lives in
 * the REST route; ingestion (extract + chunk + embed + persist) lives in
 * the worker.
 */
import { and, desc, eq, gt } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, uploadedFile } from "@/lib/db/schema";
import { s3Storage } from "./storage";

export type UploadedFileRow = typeof uploadedFile.$inferSelect;
export type UploadedFileStatus = UploadedFileRow["status"];

/**
 * External-facing shape. Strips internal-only fields:
 *   - `contentHash` (Buffer; can't cross the server→client component boundary)
 *   - `storageKey` (internal S3 key; never exposed)
 *   - `extractedMarkdown` (large; loaded on demand if a UI wants it)
 */
export type UploadedFilePublic = Omit<
  UploadedFileRow,
  "contentHash" | "storageKey" | "extractedMarkdown"
>;

export type CreateUploadedFileInput = {
  /**
   * Optional explicit UUID. The upload endpoint mints the id on the JS
   * side so it can build the S3 storage key (which embeds the file id)
   * BEFORE the row is inserted. The DB default `gen_random_uuid()` covers
   * the case when no id is supplied.
   */
  id?: string;
  collectionId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  embeddingModelId: string;
  storageKey: string;
  contentHash: Buffer;
};

export async function createUploadedFile(input: CreateUploadedFileInput): Promise<UploadedFileRow> {
  const [row] = await db
    .insert(uploadedFile)
    .values({
      ...(input.id ? { id: input.id } : {}),
      collectionId: input.collectionId,
      name: input.name,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      status: "queued",
      embeddingModelId: input.embeddingModelId,
      storageKey: input.storageKey,
      contentHash: input.contentHash,
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return row;
}

export type CreateMcpUploadedFileInput = {
  /** Pre-minted so the S3 storage key + DB row stay aligned. */
  id?: string;
  mcpServerId: string;
  mcpSessionId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  embeddingModelId: string;
  storageKey: string;
  contentHash: Buffer;
  expiresAt: Date;
};

/**
 * MCP-owned, session-scoped, ephemeral upload. Sibling of `createUploadedFile`
 * — kept separate so the Collection-mode and MCP-mode invariants stay obvious
 * at call sites (no awkward branching on a single discriminated input).
 * The CHECK constraint on `uploaded_file` enforces the XOR at the DB level
 * as defense in depth.
 */
export async function createMcpUploadedFile(
  input: CreateMcpUploadedFileInput,
): Promise<UploadedFileRow> {
  const [row] = await db
    .insert(uploadedFile)
    .values({
      ...(input.id ? { id: input.id } : {}),
      mcpServerId: input.mcpServerId,
      mcpSessionId: input.mcpSessionId,
      name: input.name,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      status: "queued",
      embeddingModelId: input.embeddingModelId,
      storageKey: input.storageKey,
      contentHash: input.contentHash,
      expiresAt: input.expiresAt,
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return row;
}

export async function loadUploadedFile(id: string): Promise<UploadedFileRow | null> {
  const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, id)).limit(1);
  return row ?? null;
}

/**
 * List files for a Collection (by slug). Ordered newest-first; paginated
 * via simple limit/offset (file counts per collection are operator-sized,
 * not user-scale).
 */
export async function listUploadedFilesForCollection(
  collectionSlug: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<UploadedFilePublic[]> {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const offset = Math.max(opts.offset ?? 0, 0);

  return db
    .select({
      id: uploadedFile.id,
      collectionId: uploadedFile.collectionId,
      mcpServerId: uploadedFile.mcpServerId,
      mcpSessionId: uploadedFile.mcpSessionId,
      expiresAt: uploadedFile.expiresAt,
      name: uploadedFile.name,
      mimeType: uploadedFile.mimeType,
      sizeBytes: uploadedFile.sizeBytes,
      status: uploadedFile.status,
      error: uploadedFile.error,
      embeddingModelId: uploadedFile.embeddingModelId,
      pageCount: uploadedFile.pageCount,
      createdAt: uploadedFile.createdAt,
      processedAt: uploadedFile.processedAt,
    })
    .from(uploadedFile)
    .innerJoin(collection, eq(collection.id, uploadedFile.collectionId))
    .where(eq(collection.slug, collectionSlug))
    .orderBy(desc(uploadedFile.createdAt))
    .limit(limit)
    .offset(offset);
}

export type UploadedFilePreview = UploadedFilePublic & {
  /** Full extracted markdown — lazily loaded (heavy column). */
  extractedMarkdown: string | null;
};

/**
 * Scoped preview loader: returns the public file shape plus the heavy
 * `extracted_markdown` column for rendering in the operator UI. Single
 * query so we don't double the slug-resolution round trip.
 *
 * Returns null when the file doesn't exist OR belongs to a different
 * collection — both are operator-facing "not found".
 */
export async function loadUploadedFilePreview(
  collectionSlug: string,
  fileId: string,
): Promise<UploadedFilePreview | null> {
  const [row] = await db
    .select({
      id: uploadedFile.id,
      collectionId: uploadedFile.collectionId,
      mcpServerId: uploadedFile.mcpServerId,
      mcpSessionId: uploadedFile.mcpSessionId,
      expiresAt: uploadedFile.expiresAt,
      name: uploadedFile.name,
      mimeType: uploadedFile.mimeType,
      sizeBytes: uploadedFile.sizeBytes,
      status: uploadedFile.status,
      error: uploadedFile.error,
      embeddingModelId: uploadedFile.embeddingModelId,
      pageCount: uploadedFile.pageCount,
      createdAt: uploadedFile.createdAt,
      processedAt: uploadedFile.processedAt,
      extractedMarkdown: uploadedFile.extractedMarkdown,
      collectionSlug: collection.slug,
    })
    .from(uploadedFile)
    .innerJoin(collection, eq(collection.id, uploadedFile.collectionId))
    .where(eq(uploadedFile.id, fileId))
    .limit(1);
  if (!row || row.collectionSlug !== collectionSlug) return null;
  const { collectionSlug: _drop, ...preview } = row;
  return preview;
}

export type FileScopedToCollection = {
  file: UploadedFileRow;
  /** True when the file's `collectionId` matches the slug — false ⇒ caller's slug is wrong. */
  inCollection: boolean;
};

/**
 * Scoped lookup used by the per-file REST routes: caller passes both
 * `collectionSlug` and `fileId`; we confirm the file belongs to that
 * Collection before returning it. Two queries because the slug → id
 * resolution shouldn't leak file membership across Collections.
 */
export async function loadUploadedFileScopedTo(
  collectionSlug: string,
  fileId: string,
): Promise<FileScopedToCollection | null> {
  const [row] = await db
    .select({ file: uploadedFile, collectionSlug: collection.slug })
    .from(uploadedFile)
    .innerJoin(collection, eq(collection.id, uploadedFile.collectionId))
    .where(eq(uploadedFile.id, fileId))
    .limit(1);
  if (!row) return null;
  return { file: row.file, inCollection: row.collectionSlug === collectionSlug };
}

export type UpdateStatusInput =
  | { status: "processing" }
  | {
      status: "ready";
      extractedMarkdown: string;
      pageCount: number | null;
    }
  | { status: "failed"; error: string };

export async function updateFileStatus(id: string, input: UpdateStatusInput): Promise<void> {
  const patch: Partial<typeof uploadedFile.$inferInsert> = { status: input.status };
  if (input.status === "ready") {
    patch.extractedMarkdown = input.extractedMarkdown;
    patch.pageCount = input.pageCount;
    patch.processedAt = new Date();
    patch.error = null;
  } else if (input.status === "failed") {
    patch.error = input.error.slice(0, 4000);
    patch.processedAt = new Date();
  }
  await db.update(uploadedFile).set(patch).where(eq(uploadedFile.id, id));
}

// ---------------------------------------------------------------------------
// MCP-owned file helpers (file-workbench template)
// ---------------------------------------------------------------------------

export type McpFilePublic = {
  file_id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  status: UploadedFileStatus;
  expires_at: Date;
  created_at: Date;
};

/**
 * List MCP-owned files for a (server, session) pair. Filters out expired
 * rows defensively in addition to the cleanup job — a query landing during
 * the cleanup interval still doesn't surface stale files.
 */
export async function listMcpFilesForSession(
  mcpServerId: string,
  mcpSessionId: string,
): Promise<McpFilePublic[]> {
  const rows = await db
    .select({
      id: uploadedFile.id,
      name: uploadedFile.name,
      mimeType: uploadedFile.mimeType,
      sizeBytes: uploadedFile.sizeBytes,
      status: uploadedFile.status,
      expiresAt: uploadedFile.expiresAt,
      createdAt: uploadedFile.createdAt,
    })
    .from(uploadedFile)
    .where(
      and(
        eq(uploadedFile.mcpServerId, mcpServerId),
        eq(uploadedFile.mcpSessionId, mcpSessionId),
        gt(uploadedFile.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(uploadedFile.createdAt));
  return rows.map((r) => ({
    file_id: r.id,
    name: r.name,
    mime_type: r.mimeType,
    size_bytes: r.sizeBytes,
    status: r.status,
    expires_at: r.expiresAt!, // non-null per the CHECK constraint
    created_at: r.createdAt,
  }));
}

/**
 * Delete an MCP-owned file iff it belongs to the (server, session) pair.
 * Returns `false` when the file doesn't exist OR belongs to a different
 * session — same surface for both so we don't leak "this id exists" probes.
 */
export async function deleteMcpFileScopedToSession(
  fileId: string,
  mcpServerId: string,
  mcpSessionId: string,
): Promise<{ deleted: boolean }> {
  const [row] = await db
    .delete(uploadedFile)
    .where(
      and(
        eq(uploadedFile.id, fileId),
        eq(uploadedFile.mcpServerId, mcpServerId),
        eq(uploadedFile.mcpSessionId, mcpSessionId),
      ),
    )
    .returning({ storageKey: uploadedFile.storageKey });
  if (!row) return { deleted: false };
  try {
    await s3Storage().delete(row.storageKey);
  } catch (err) {
    // Same rationale as `deleteUploadedFile`: orphan S3 object is bounded
    // and recoverable; lost DB row isn't.
    console.warn("s3 delete failed; orphan mcp object left behind", {
      storageKey: row.storageKey,
      err: err instanceof Error ? err.message : String(err),
    });
  }
  return { deleted: true };
}

/**
 * Delete a file: DB row first (cascades chunks + embeddings via FKs), then
 * the S3 object. If the S3 delete fails the DB row is already gone — the
 * orphan object is bounded and cleanable via bucket lifecycle rules.
 */
export async function deleteUploadedFile(id: string): Promise<{ deleted: boolean }> {
  const [row] = await db
    .delete(uploadedFile)
    .where(eq(uploadedFile.id, id))
    .returning({ storageKey: uploadedFile.storageKey });
  if (!row) return { deleted: false };
  try {
    await s3Storage().delete(row.storageKey);
  } catch (err) {
    // Don't fail the delete — operator already removed the DB row; orphan
    // S3 objects are recoverable but inverse isn't.
    console.warn("s3 delete failed; orphan object left behind", {
      storageKey: row.storageKey,
      err: err instanceof Error ? err.message : String(err),
    });
  }
  return { deleted: true };
}

export async function countFilesForCollection(collectionId: string): Promise<number> {
  const rows = await db
    .select({ id: uploadedFile.id })
    .from(uploadedFile)
    .where(eq(uploadedFile.collectionId, collectionId));
  return rows.length;
}

/** Used by the worker's safety-net: confirm a queued file still exists before processing. */
export async function fileExists(id: string): Promise<boolean> {
  const [row] = await db
    .select({ id: uploadedFile.id })
    .from(uploadedFile)
    .where(eq(uploadedFile.id, id))
    .limit(1);
  return !!row;
}
