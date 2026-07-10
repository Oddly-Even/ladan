/**
 * Service layer for `uploaded_file`. Pure DB operations + S3 object
 * cleanup on delete. Upload (multipart parse + S3 put + insert) lives in
 * the REST route; ingestion (extract + chunk + embed + persist) lives in
 * the worker.
 */
import { and, count, desc, eq, gt, inArray, isNull, like, notInArray, or } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, dataSource, sourceDocument, uploadedFile } from "@/lib/db/schema";
import type { AuthorityTier } from "@/lib/authority/tiers";
import type { SensitivityLevel } from "@/lib/confidentiality/levels";
import { recordDcatFileChanges } from "@/lib/dcat/changelog";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import { buildFileRef } from "@/lib/mcp/tools/session-files/file-ref";
import type { AudioMetadata, TranscriptSegment } from "./extract";
import {
  assetStorageKeysForFiles,
  deleteAssetObjects,
  deleteAssetObjectsForFiles,
} from "./asset-store";
import { s3Storage } from "./storage";

export type UploadedFileRow = typeof uploadedFile.$inferSelect;
export type UploadedFileStatus = UploadedFileRow["status"];

/**
 * External-facing shape. Strips internal-only fields:
 *   - `contentHash` (Buffer; can't cross the server→client component boundary)
 *   - `storageKey` (internal S3 key; never exposed)
 *   - `extractedMarkdown` (large; loaded on demand if a UI wants it)
 *   - `transcriptionModelId` (internal ingest wiring; the UI never needs it)
 *   - `audioMetadata` (surfaced by the audio_metadata tool, not the file list)
 *   - `dataSourceId` (internal push-source tag; the file list never needs it)
 *   - `externalId` (internal push-source identity; same)
 *   - `linkedFromUrl` (internal crawled-dataset sweep scoping; same)
 */
export type UploadedFilePublic = Omit<
  UploadedFileRow,
  | "contentHash"
  | "storageKey"
  | "extractedMarkdown"
  | "transcriptionModelId"
  | "audioMetadata"
  | "dataSourceId"
  | "externalId"
  | "linkedFromUrl"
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
  /**
   * Set ⇔ the file arrived via the binary push endpoint, tagging it to a push
   * data source so it lives under the same source wrapper as that source's text
   * documents. Only valid in the collection-owned mode.
   */
  dataSourceId?: string;
  /**
   * Pusher-supplied stable identity within `dataSourceId` — enables
   * upsert-in-place + delete-by-external-id for binary pushes. Only
   * meaningful together with `dataSourceId`.
   */
  externalId?: string;
  /** Crawled dataset files: the page the tabular link was found on. */
  linkedFromUrl?: string;
  /** Operator-assigned provenance tier; defaults to the column default when omitted. */
  authorityTier?: AuthorityTier;
  /** Operator-assigned confidentiality tier; defaults to the column default when omitted. */
  sensitivity?: SensitivityLevel;
};

export async function createUploadedFile(input: CreateUploadedFileInput): Promise<UploadedFileRow> {
  const [row] = await db
    .insert(uploadedFile)
    .values({
      ...(input.id ? { id: input.id } : {}),
      collectionId: input.collectionId,
      dataSourceId: input.dataSourceId ?? null,
      externalId: input.externalId ?? null,
      linkedFromUrl: input.linkedFromUrl ?? null,
      name: input.name,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      status: "queued",
      embeddingModelId: input.embeddingModelId,
      storageKey: input.storageKey,
      contentHash: input.contentHash,
      ...(input.authorityTier ? { authorityTier: input.authorityTier } : {}),
      ...(input.sensitivity ? { sensitivity: input.sensitivity } : {}),
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return row;
}

export type CreateMcpUploadedFileInput = {
  /** Pre-minted so the S3 storage key + DB row stay aligned. */
  id?: string;
  mcpServerId: string;
  /** Set ⇒ session-scoped ephemeral. Undefined ⇒ host-scoped permanent. */
  mcpSessionId: string | undefined;
  name: string;
  mimeType: string;
  sizeBytes: number;
  embeddingModelId: string;
  /** Audio-transcription uploads only; resolved by the audio extractor. */
  transcriptionModelId?: string | null;
  storageKey: string;
  contentHash: Buffer;
  /** Set ⇒ session-scoped. Null ⇒ host-scoped (never expires). */
  expiresAt: Date | null;
};

/**
 * MCP-owned upload — either session-scoped + ephemeral (`mcpSessionId` +
 * `expiresAt` set) OR host-scoped + permanent (both null). Sibling of
 * `createUploadedFile` for Collection-owned files. The CHECK constraint on
 * `uploaded_file` enforces the XOR at the DB level as defense in depth.
 */
export async function createMcpUploadedFile(
  input: CreateMcpUploadedFileInput,
): Promise<UploadedFileRow> {
  const [row] = await db
    .insert(uploadedFile)
    .values({
      ...(input.id ? { id: input.id } : {}),
      mcpServerId: input.mcpServerId,
      mcpSessionId: input.mcpSessionId ?? null,
      name: input.name,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      status: "queued",
      embeddingModelId: input.embeddingModelId,
      transcriptionModelId: input.transcriptionModelId ?? null,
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
 * Resolve a push-uploaded file by its pusher-supplied identity. Backs the
 * upsert-in-place check in `performUpload` and the file branch of
 * `DELETE /api/sources/{id}/documents/{externalId}`.
 */
export async function loadUploadedFileByExternalId(
  dataSourceId: string,
  externalId: string,
): Promise<UploadedFileRow | null> {
  const [row] = await db
    .select()
    .from(uploadedFile)
    .where(
      and(eq(uploadedFile.dataSourceId, dataSourceId), eq(uploadedFile.externalId, externalId)),
    )
    .limit(1);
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
      authorityTier: uploadedFile.authorityTier,
      sensitivity: uploadedFile.sensitivity,
      embeddingModelId: uploadedFile.embeddingModelId,
      pageCount: uploadedFile.pageCount,
      createdAt: uploadedFile.createdAt,
      processedAt: uploadedFile.processedAt,
      tabularMetadata: uploadedFile.tabularMetadata,
      transcriptSegments: uploadedFile.transcriptSegments,
      transcriptLanguage: uploadedFile.transcriptLanguage,
      durationSeconds: uploadedFile.durationSeconds,
    })
    .from(uploadedFile)
    .innerJoin(collection, eq(collection.id, uploadedFile.collectionId))
    .where(eq(collection.slug, collectionSlug))
    .orderBy(desc(uploadedFile.createdAt))
    .limit(limit)
    .offset(offset);
}

/** Total file count for a Collection (by slug) — drives pagination. */
export async function countUploadedFilesForCollection(collectionSlug: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(uploadedFile)
    .innerJoin(collection, eq(collection.id, uploadedFile.collectionId))
    .where(eq(collection.slug, collectionSlug));
  return row?.value ?? 0;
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
      authorityTier: uploadedFile.authorityTier,
      sensitivity: uploadedFile.sensitivity,
      embeddingModelId: uploadedFile.embeddingModelId,
      pageCount: uploadedFile.pageCount,
      createdAt: uploadedFile.createdAt,
      processedAt: uploadedFile.processedAt,
      tabularMetadata: uploadedFile.tabularMetadata,
      transcriptSegments: uploadedFile.transcriptSegments,
      transcriptLanguage: uploadedFile.transcriptLanguage,
      durationSeconds: uploadedFile.durationSeconds,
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

/**
 * Set one classification axis on an uploaded file and re-label its ingested
 * document in one transaction — the per-file mirror of
 * `setDataSourceAuthorityTier` / `setDataSourceSensitivity`. The file's
 * `source_document` is keyed `(kind='manual_upload', external_id = fileId)`;
 * no re-embed / reconcile — neither label is part of any content hash and the
 * clearance gate reads them live. Returns null when the id is unknown.
 */
export async function setUploadedFileClassification(
  fileId: string,
  patch: { authorityTier: AuthorityTier } | { sensitivity: SensitivityLevel },
): Promise<{ collectionId: string | null } | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(uploadedFile)
      .set(patch)
      .where(eq(uploadedFile.id, fileId))
      .returning({ collectionId: uploadedFile.collectionId });
    if (!row) return null;
    await tx
      .update(sourceDocument)
      .set(patch)
      .where(and(eq(sourceDocument.kind, "manual_upload"), eq(sourceDocument.externalId, fileId)));
    return { collectionId: row.collectionId };
  });
}

export type UpdateStatusInput =
  | { status: "processing" }
  | {
      status: "ready";
      extractedMarkdown: string;
      pageCount: number | null;
      /** Transcribed audio only — see `TranscriptMedia`. Omitted for other formats. */
      transcriptSegments?: TranscriptSegment[] | null;
      transcriptLanguage?: string | null;
      durationSeconds?: number | null;
      audioMetadata?: AudioMetadata | null;
    }
  | { status: "failed"; error: string };

export async function updateFileStatus(id: string, input: UpdateStatusInput): Promise<void> {
  const patch: Partial<typeof uploadedFile.$inferInsert> = { status: input.status };
  if (input.status === "ready") {
    patch.extractedMarkdown = input.extractedMarkdown;
    patch.pageCount = input.pageCount;
    patch.transcriptSegments = input.transcriptSegments ?? null;
    patch.transcriptLanguage = input.transcriptLanguage ?? null;
    patch.durationSeconds = input.durationSeconds ?? null;
    patch.audioMetadata = input.audioMetadata ?? null;
    patch.processedAt = new Date();
    patch.error = null;
  } else if (input.status === "failed") {
    patch.error = input.error.slice(0, 4000);
    patch.processedAt = new Date();
  }
  const rows = await db.update(uploadedFile).set(patch).where(eq(uploadedFile.id, id)).returning({
    id: uploadedFile.id,
    name: uploadedFile.name,
    collectionId: uploadedFile.collectionId,
    dataSourceId: uploadedFile.dataSourceId,
    contentHash: uploadedFile.contentHash,
  });
  // The files surface only lists ready files, so ready is the event point.
  const row = rows[0];
  if (input.status === "ready" && row?.collectionId) {
    await recordDcatFileChanges("create", [
      {
        id: row.id,
        collectionId: row.collectionId,
        dataSourceId: row.dataSourceId,
        name: row.name,
        contentHashHex: row.contentHash?.toString("hex") ?? null,
      },
    ]);
  }
}

/**
 * Atomically claim an untranscribed audio file for transcription — flips
 * `ready` (first start) or `failed` (explicit retry) → `processing`, so two
 * racing transcribe calls start at most one billed job.
 */
export async function claimAudioTranscription(id: string): Promise<boolean> {
  const rows = await db
    .update(uploadedFile)
    .set({ status: "processing", error: null })
    .where(and(eq(uploadedFile.id, id), inArray(uploadedFile.status, ["ready", "failed"])))
    .returning({ id: uploadedFile.id });
  return rows.length > 0;
}

// ---------------------------------------------------------------------------
// MCP-owned file helpers (file-workbench template)
// ---------------------------------------------------------------------------

export type McpFilePublic = {
  /**
   * Composite `{name}#{uuid}` — the canonical reference passed to qa /
   * summarize / delete_file. The `name` field below is denormalized for
   * UI rendering; treat `file_id` as authoritative.
   */
  file_id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  status: UploadedFileStatus;
  /** Null for host-scoped (permanent) files. */
  expires_at: Date | null;
  /** "session" when bound to the current chat session; "host" when permanent. */
  scope: "session" | "host";
  created_at: Date;
};

/**
 * Files visible from a (server, session) pair: session-scoped rows for that
 * exact session AND all host-scoped (`mcpSessionId IS NULL`) rows for the
 * server. Filters out expired rows defensively — a query landing during the
 * cleanup interval still doesn't surface stale files. Host-scoped rows have
 * `expires_at = NULL` and are returned unconditionally.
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
      mcpSessionId: uploadedFile.mcpSessionId,
      expiresAt: uploadedFile.expiresAt,
      createdAt: uploadedFile.createdAt,
    })
    .from(uploadedFile)
    .where(
      and(
        eq(uploadedFile.mcpServerId, mcpServerId),
        or(
          // session-scoped: must match session AND not expired
          and(eq(uploadedFile.mcpSessionId, mcpSessionId), gt(uploadedFile.expiresAt, new Date())),
          // host-scoped: session id is NULL, no expiry
          isNull(uploadedFile.mcpSessionId),
        ),
      ),
    )
    .orderBy(desc(uploadedFile.createdAt));
  return rows.map((r) => ({
    file_id: buildFileRef(r.id, r.name),
    name: r.name,
    mime_type: r.mimeType,
    size_bytes: r.sizeBytes,
    status: r.status,
    expires_at: r.expiresAt,
    scope: r.mcpSessionId === null ? "host" : "session",
    created_at: r.createdAt,
  }));
}

/**
 * Files visible at the server level alone: host-scoped rows only
 * (`mcpSessionId IS NULL`). Used by file-workbench tools when the operator
 * has enabled `skip_session_check` — files are stored host-scoped under
 * that config so this is the only pool to surface.
 */
export async function listMcpFilesForServer(mcpServerId: string): Promise<McpFilePublic[]> {
  const rows = await db
    .select({
      id: uploadedFile.id,
      name: uploadedFile.name,
      mimeType: uploadedFile.mimeType,
      sizeBytes: uploadedFile.sizeBytes,
      status: uploadedFile.status,
      mcpSessionId: uploadedFile.mcpSessionId,
      expiresAt: uploadedFile.expiresAt,
      createdAt: uploadedFile.createdAt,
    })
    .from(uploadedFile)
    .where(and(eq(uploadedFile.mcpServerId, mcpServerId), isNull(uploadedFile.mcpSessionId)))
    .orderBy(desc(uploadedFile.createdAt));
  return rows.map((r) => ({
    file_id: buildFileRef(r.id, r.name),
    name: r.name,
    mime_type: r.mimeType,
    size_bytes: r.sizeBytes,
    status: r.status,
    expires_at: r.expiresAt,
    scope: r.mcpSessionId === null ? "host" : "session",
    created_at: r.createdAt,
  }));
}

/**
 * A transcribed audio file plus its time-coded segments, scoped to a session.
 * Returned by the loaders the audio tools (transcribe / get_transcript /
 * transcription_status / audio_metadata) use.
 */
export type McpTranscriptFile = {
  id: string;
  name: string;
  status: UploadedFileStatus;
  mimeType: string;
  sizeBytes: number;
  error: string | null;
  transcriptSegments: TranscriptSegment[] | null;
  transcriptLanguage: string | null;
  durationSeconds: number | null;
  audioMetadata: AudioMetadata | null;
  /** Model the transcribe tool starts the billed job with (stamped at upload). */
  transcriptionModelId: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  /** Full transcript text — fallback when the provider returned no segments. */
  extractedMarkdown: string | null;
};

const TRANSCRIPT_COLUMNS = {
  id: uploadedFile.id,
  name: uploadedFile.name,
  status: uploadedFile.status,
  mimeType: uploadedFile.mimeType,
  sizeBytes: uploadedFile.sizeBytes,
  error: uploadedFile.error,
  transcriptSegments: uploadedFile.transcriptSegments,
  transcriptLanguage: uploadedFile.transcriptLanguage,
  durationSeconds: uploadedFile.durationSeconds,
  audioMetadata: uploadedFile.audioMetadata,
  transcriptionModelId: uploadedFile.transcriptionModelId,
  createdAt: uploadedFile.createdAt,
  expiresAt: uploadedFile.expiresAt,
  extractedMarkdown: uploadedFile.extractedMarkdown,
} as const;

/**
 * (server, session) visibility filter shared by the transcript loaders:
 * session-scoped rows for this exact session (not expired) OR host-scoped rows
 * under the server. When `sessionId` is undefined (skip_session_check), only
 * host-scoped rows match.
 */
function transcriptScopeFilter(mcpServerId: string, mcpSessionId: string | undefined) {
  return and(eq(uploadedFile.mcpServerId, mcpServerId), sessionId(mcpSessionId));
  function sessionId(sid: string | undefined) {
    return sid
      ? or(
          and(eq(uploadedFile.mcpSessionId, sid), gt(uploadedFile.expiresAt, new Date())),
          isNull(uploadedFile.mcpSessionId),
        )
      : isNull(uploadedFile.mcpSessionId);
  }
}

/**
 * Load one audio file by UUID, scoped to the (server, session) pair. The
 * `audio/%` MIME filter is part of the match: a non-audio id (PDF, text) must
 * miss here so `transcribe` rejects it as "not found" rather than answering
 * with an empty transcript for a file that was never transcribed.
 */
export async function loadMcpAudioFileForSession(
  mcpServerId: string,
  mcpSessionId: string | undefined,
  fileUuid: string,
): Promise<McpTranscriptFile | null> {
  const [row] = await db
    .select(TRANSCRIPT_COLUMNS)
    .from(uploadedFile)
    .where(
      and(
        eq(uploadedFile.id, fileUuid),
        like(uploadedFile.mimeType, "audio/%"),
        transcriptScopeFilter(mcpServerId, mcpSessionId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Load the most-recently-uploaded audio file in the (server, session) pair —
 * the default target when an audio tool is called without a file_id. Audio is
 * identified by an `audio/*` MIME type.
 */
export async function loadLatestMcpAudioFileForSession(
  mcpServerId: string,
  mcpSessionId: string | undefined,
): Promise<McpTranscriptFile | null> {
  const [row] = await db
    .select(TRANSCRIPT_COLUMNS)
    .from(uploadedFile)
    .where(
      and(like(uploadedFile.mimeType, "audio/%"), transcriptScopeFilter(mcpServerId, mcpSessionId)),
    )
    .orderBy(desc(uploadedFile.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * Delete an MCP-owned file iff visible from the (server, session) pair:
 *   - session-scoped rows owned by `mcpSessionId`, OR
 *   - host-scoped rows under `mcpServerId` (any session can delete; they're
 *     long-lived storage the operator/host manages).
 *
 * When `mcpSessionId` is undefined (skip_session_check mode), only host-scoped
 * rows are matched.
 *
 * When `expectedName` is supplied (called from the file-workbench
 * `delete_file` tool with a composite file_id), the stored name must match
 * after NFC normalization or the row is left intact. Mismatches return the
 * same `{deleted: false}` surface as "id not found" — diverging would leak
 * that a given UUID exists under a different name.
 *
 * Returns `false` when not found — same surface as "exists but you don't own
 * it" so we don't leak id existence.
 */
export async function deleteMcpFileScopedToSession(
  fileId: string,
  mcpServerId: string,
  mcpSessionId: string | undefined,
  expectedName?: string,
): Promise<{ deleted: boolean }> {
  const scopeFilter = mcpSessionId
    ? or(eq(uploadedFile.mcpSessionId, mcpSessionId), isNull(uploadedFile.mcpSessionId))
    : isNull(uploadedFile.mcpSessionId);
  if (expectedName !== undefined) {
    // Pre-flight name match: pull the row's name (still gated by server +
    // session scoping) and bail if it doesn't match. No row → silent miss.
    const [scoped] = await db
      .select({ name: uploadedFile.name })
      .from(uploadedFile)
      .where(
        and(eq(uploadedFile.id, fileId), eq(uploadedFile.mcpServerId, mcpServerId), scopeFilter),
      )
      .limit(1);
    if (!scoped) return { deleted: false };
    if (scoped.name.normalize("NFC") !== expectedName.normalize("NFC")) {
      return { deleted: false };
    }
  }
  // Capture asset keys before the cascade removes the file_asset rows; only
  // delete the objects once the scoped row delete actually succeeds (the scope
  // filter may match nothing, in which case the file — and its assets — stay).
  const assetKeys = await assetStorageKeysForFiles([fileId]);
  const [row] = await db
    .delete(uploadedFile)
    .where(and(eq(uploadedFile.id, fileId), eq(uploadedFile.mcpServerId, mcpServerId), scopeFilter))
    .returning({ storageKey: uploadedFile.storageKey });
  if (!row) return { deleted: false };
  await deleteAssetObjects(assetKeys);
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
 * Delete a file: DB rows first, then the S3 object. If the S3 delete fails
 * the DB rows are already gone — the orphan object is bounded and cleanable
 * via bucket lifecycle rules.
 *
 * Collection-owned files index through a `manual_upload` source_document
 * (externalId = this file's UUID, written by `persistFileChunks`) and the
 * chunks hang off THAT row, not this one — so it must be deleted explicitly
 * (chunks cascade from it) or the content stays searchable forever.
 */
export async function deleteUploadedFile(id: string): Promise<{ deleted: boolean }> {
  // Read + delete asset objects before the cascade removes the file_asset rows.
  await deleteAssetObjectsForFiles([id]);
  const [row] = await db.delete(uploadedFile).where(eq(uploadedFile.id, id)).returning({
    id: uploadedFile.id,
    name: uploadedFile.name,
    dataSourceId: uploadedFile.dataSourceId,
    storageKey: uploadedFile.storageKey,
    collectionId: uploadedFile.collectionId,
    tabularMetadata: uploadedFile.tabularMetadata,
  });
  if (!row) return { deleted: false };
  if (row.collectionId) {
    await recordDcatFileChanges("delete", [
      {
        id: row.id,
        collectionId: row.collectionId,
        dataSourceId: row.dataSourceId,
        name: row.name,
      },
    ]);
  }
  await db
    .delete(sourceDocument)
    .where(and(eq(sourceDocument.kind, "manual_upload"), eq(sourceDocument.externalId, id)));
  // The xlsx tabular path stores one converted CSV per sheet as sibling
  // objects (`…/sheets/{idx}-{slug}.csv`) — delete them with the file. CSV
  // files reuse `storageKey` as the sheet key, so the filter skips them.
  const sheetKeys = (row.tabularMetadata?.sheets ?? [])
    .map((s) => s.sheetStorageKey)
    .filter((key) => key !== row.storageKey);
  const results = await Promise.allSettled(
    [row.storageKey, ...sheetKeys].map((key) => s3Storage().delete(key)),
  );
  if (results.some((r) => r.status === "rejected")) {
    // Don't fail the delete — operator already removed the DB row; orphan
    // S3 objects are recoverable but inverse isn't.
    console.warn("s3 delete failed; orphan object(s) left behind", {
      storageKey: row.storageKey,
    });
  }
  // Collection-owned file: its chunks cascade-deleted; reconcile drops their
  // rows from the collection's derived tables. Session/host files have no
  // collection and never reached Tier-2.
  if (row.collectionId) {
    await enqueueReconcileForCollections([row.collectionId]);
  }
  return { deleted: true };
}

/**
 * Selector for {@link bulkDeleteUploadedFiles}:
 *   - `{ ids }`      — delete exactly these files (intersected with the
 *                      collection, so cross-collection ids are ignored).
 *   - `{ all, exceptIds }` — delete every file in the collection except these
 *                      (the "select all N across pages, minus a few" mode).
 */
export type BulkDeleteSelector = { ids: string[] } | { all: true; exceptIds: string[] };

/**
 * Batch delete: one DB delete, one batched asset/S3 cleanup, one reconcile
 * enqueue per affected collection. Always scoped to `collectionSlug` so an
 * `ids` selector can never reach into another collection. Returns the number
 * of rows actually removed. Same orphan-tolerant S3 stance as the single
 * {@link deleteUploadedFile}: a failed object delete is logged, not fatal.
 */
export async function bulkDeleteUploadedFiles(
  collectionSlug: string,
  selector: BulkDeleteSelector,
): Promise<{ deleted: number }> {
  const [col] = await db
    .select({ id: collection.id })
    .from(collection)
    .where(eq(collection.slug, collectionSlug))
    .limit(1);
  if (!col) return { deleted: 0 };

  // Resolve the concrete id list, always scoped to this collection.
  let ids: string[];
  if ("ids" in selector) {
    if (selector.ids.length === 0) return { deleted: 0 };
    const rows = await db
      .select({ id: uploadedFile.id })
      .from(uploadedFile)
      .where(and(eq(uploadedFile.collectionId, col.id), inArray(uploadedFile.id, selector.ids)));
    ids = rows.map((r) => r.id);
  } else {
    const scope =
      selector.exceptIds.length > 0
        ? and(
            eq(uploadedFile.collectionId, col.id),
            notInArray(uploadedFile.id, selector.exceptIds),
          )
        : eq(uploadedFile.collectionId, col.id);
    const rows = await db.select({ id: uploadedFile.id }).from(uploadedFile).where(scope);
    ids = rows.map((r) => r.id);
  }
  if (ids.length === 0) return { deleted: 0 };

  // Asset objects first (before the cascade removes the file_asset rows).
  await deleteAssetObjectsForFiles(ids);

  const rows = await db.delete(uploadedFile).where(inArray(uploadedFile.id, ids)).returning({
    id: uploadedFile.id,
    name: uploadedFile.name,
    dataSourceId: uploadedFile.dataSourceId,
    storageKey: uploadedFile.storageKey,
    collectionId: uploadedFile.collectionId,
    tabularMetadata: uploadedFile.tabularMetadata,
  });
  await recordDcatFileChanges(
    "delete",
    rows
      .filter((r) => r.collectionId)
      .map((r) => ({
        id: r.id,
        collectionId: r.collectionId!,
        dataSourceId: r.dataSourceId,
        name: r.name,
      })),
  );

  // The files' manual_upload source_documents own the chunks — drop them too
  // (same rationale as the single deleteUploadedFile).
  await db
    .delete(sourceDocument)
    .where(and(eq(sourceDocument.kind, "manual_upload"), inArray(sourceDocument.externalId, ids)));

  // Per-sheet CSV siblings (xlsx tabular ingest) ride along with each file.
  const keys = rows.flatMap((r) => [
    r.storageKey,
    ...(r.tabularMetadata?.sheets ?? [])
      .map((s) => s.sheetStorageKey)
      .filter((key) => key !== r.storageKey),
  ]);
  const results = await Promise.allSettled(keys.map((key) => s3Storage().delete(key)));
  const orphaned = results.filter((r) => r.status === "rejected").length;
  if (orphaned > 0) {
    console.warn("bulk s3 delete: some objects left behind", { orphaned, total: keys.length });
  }

  if (col.id) {
    // Chunks cascade-deleted by FK; reconcile drops their derived-table rows.
    await enqueueReconcileForCollections([col.id]);
  }
  return { deleted: rows.length };
}

/**
 * Delete every uploaded file owned by a data source — used before the
 * `data_source` row itself goes (web sources with crawled dataset files).
 * The FK cascade alone would drop the DB rows but orphan the S3 objects
 * (and xlsx sheet siblings); going through `deleteUploadedFile` keeps the
 * teardown complete. Counts are operator-sized (one file per linked
 * dataset), so a per-row loop is fine.
 */
export async function deleteUploadedFilesForDataSource(
  dataSourceId: string,
): Promise<{ deleted: number }> {
  const rows = await db
    .select({ id: uploadedFile.id })
    .from(uploadedFile)
    .where(eq(uploadedFile.dataSourceId, dataSourceId));
  for (const row of rows) {
    await deleteUploadedFile(row.id);
  }
  return { deleted: rows.length };
}

/**
 * Delete every uploaded file owned by a collection — used before the
 * `collection` row itself goes. The FK cascade alone would drop the DB rows
 * but orphan the S3 objects (and xlsx sheet siblings). Catches files keyed
 * either way: by `collection_id` directly, or by a `data_source` belonging to
 * the collection (push/dataset/crawled-dataset files).
 */
export async function deleteUploadedFilesForCollection(
  collectionId: string,
): Promise<{ deleted: number }> {
  const rows = await db
    .selectDistinct({ id: uploadedFile.id })
    .from(uploadedFile)
    .leftJoin(dataSource, eq(dataSource.id, uploadedFile.dataSourceId))
    .where(
      or(eq(uploadedFile.collectionId, collectionId), eq(dataSource.collectionId, collectionId)),
    );
  for (const row of rows) {
    await deleteUploadedFile(row.id);
  }
  return { deleted: rows.length };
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

/**
 * Tiny helper used by file-workbench tools that surface error responses
 * with a composite file_id — the wait/upload errors expose the UUID but
 * not the original filename, so we look it up here for the composite.
 * Returns null if the row vanished.
 */
export async function loadUploadedFileName(id: string): Promise<string | null> {
  const [row] = await db
    .select({ name: uploadedFile.name })
    .from(uploadedFile)
    .where(eq(uploadedFile.id, id))
    .limit(1);
  return row?.name ?? null;
}

export class FileIngestTimeoutError extends Error {
  readonly fileId: string;
  readonly lastStatus: UploadedFileStatus;
  readonly waitedMs: number;
  constructor(fileId: string, lastStatus: UploadedFileStatus, waitedMs: number) {
    super(
      `file ${fileId} still ${lastStatus} after ${waitedMs}ms — ingestion has not yet completed`,
    );
    this.name = "FileIngestTimeoutError";
    this.fileId = fileId;
    this.lastStatus = lastStatus;
    this.waitedMs = waitedMs;
  }
}

export class FileIngestFailedError extends Error {
  readonly fileId: string;
  readonly detail: string | null;
  constructor(fileId: string, detail: string | null) {
    super(`file ${fileId} ingestion failed${detail ? `: ${detail}` : ""}`);
    this.name = "FileIngestFailedError";
    this.fileId = fileId;
    this.detail = detail;
  }
}

/**
 * Poll `uploaded_file.status` until it reaches `ready` (success) or
 * `failed` (error). Throws `FileIngestTimeoutError` after `timeoutMs`
 * (default 30s) if the file is still `queued`/`processing`. Used by
 * the MCP `ingest_url` tool so callers (LLMs) never observe an
 * intermediate state — a subsequent `qa`/`summarize` is guaranteed
 * to find the file ready.
 *
 * The wait is interruptible and re-reads on a short cadence — fine
 * for typical ingest times of <5s; the timeout exists to bound MCP
 * tool latency, not to enforce a hard limit on actual ingest cost.
 */
export async function waitForFileReady(
  fileId: string,
  opts: { timeoutMs?: number; pollMs?: number } = {},
): Promise<UploadedFileRow> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const pollMs = opts.pollMs ?? 400;
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let lastStatus: UploadedFileStatus = "queued";
  for (;;) {
    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, fileId)).limit(1);
    if (!row) throw new Error(`file ${fileId} not found`);
    lastStatus = row.status;
    if (row.status === "ready") return row;
    if (row.status === "failed") throw new FileIngestFailedError(fileId, row.error);
    if (Date.now() >= deadline) {
      throw new FileIngestTimeoutError(fileId, lastStatus, Date.now() - startedAt);
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

export type TranscriptWaitResult =
  | {
      /**
       * "ready": transcript landed. "not_started": the file finished ingesting
       * but no transcription is running (the job writes `ready` together with
       * the segments, so ready-without-segments means transcribe was never
       * called — or its claim was lost). "failed": the transcription (or
       * ingest) failed; see `file.error`. "timeout": still processing when the
       * budget ran out.
       */
      outcome: "ready" | "not_started" | "failed" | "timeout";
      file: McpTranscriptFile;
    }
  | { outcome: "missing"; file: null };

/**
 * Poll an audio file's row until its transcript lands (`ready` +
 * `transcriptSegments` written in the same UPDATE by the transcribe-audio
 * job), the job fails, or `timeoutMs` elapses. Returns a discriminated
 * outcome instead of throwing — the `get_transcript` tool maps every arm to
 * a tool result. `onPoll` fires after each sleep with the elapsed time so the
 * caller can emit MCP progress notifications during long waits.
 */
export async function waitForTranscript(
  fileId: string,
  opts: { timeoutMs: number; pollMs?: number; onPoll?: (elapsedMs: number) => void },
): Promise<TranscriptWaitResult> {
  const pollMs = opts.pollMs ?? 500;
  const startedAt = Date.now();
  const deadline = startedAt + opts.timeoutMs;
  for (;;) {
    const [row] = await db
      .select(TRANSCRIPT_COLUMNS)
      .from(uploadedFile)
      .where(eq(uploadedFile.id, fileId))
      .limit(1);
    if (!row) return { outcome: "missing", file: null };
    if (row.status === "failed") return { outcome: "failed", file: row };
    if (row.status === "ready") {
      return { outcome: row.transcriptSegments == null ? "not_started" : "ready", file: row };
    }
    if (Date.now() >= deadline) return { outcome: "timeout", file: row };
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    opts.onPoll?.(Date.now() - startedAt);
  }
}
