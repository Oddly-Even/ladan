/**
 * Uploaded-file commands — shared controller for
 * `src/app/actions/uploaded-files.ts` and the management MCP tools. Binary
 * upload (`uploadFileCommand`) takes a `File` and is driven only by the web
 * action; the management MCP server exposes list / preview / delete / reingest.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import {
  bulkDeleteUploadedFiles,
  countUploadedFilesForCollection,
  deleteUploadedFile,
  listUploadedFilesForCollection,
  loadUploadedFilePreview,
  loadUploadedFileScopedTo,
  setUploadedFileClassification,
  type BulkDeleteSelector,
} from "@/lib/files/uploaded-files";
import { enqueueFileIngest } from "@/lib/queue/file-ingest-queue";
import { performUpload } from "@/lib/files/upload";
import type { AuthorityTier } from "@/lib/authority/tiers";
import type { SensitivityLevel } from "@/lib/confidentiality/levels";
import { actorFields } from "./audit";

/** Array form — used by the management MCP `list_files` tool (output schema). */
export function listFilesForCollectionCommand(
  authz: AuthzContext,
  slug: string,
  opts?: { limit?: number; offset?: number },
) {
  authz.require("read", "Collection");
  return listUploadedFilesForCollection(slug, opts);
}

/** Paginated form — `{ items, total }`, used by the web Files panel. */
export async function listFilesPageCommand(
  authz: AuthzContext,
  slug: string,
  opts?: { limit?: number; offset?: number },
) {
  authz.require("read", "Collection");
  const [items, total] = await Promise.all([
    listUploadedFilesForCollection(slug, opts),
    countUploadedFilesForCollection(slug),
  ]);
  return { items, total };
}

export function bulkDeleteFilesCommand(
  authz: AuthzContext,
  slug: string,
  selector: BulkDeleteSelector,
) {
  authz.require("update", "Collection");
  const mode = "ids" in selector ? "ids" : "all";
  const requested = "ids" in selector ? selector.ids.length : undefined;
  return withAudit(
    {
      // Same vocabulary choice as `file.delete` (line below) — bundle under
      // collection update with a subtype tag; one audit row for the batch.
      action: "admin.collection.update",
      ...actorFields(authz),
      targetType: "uploaded_file",
      params: {
        subtype: "file.bulk_delete",
        collectionSlug: slug,
        mode,
        ...(requested !== undefined ? { requested } : {}),
      },
    },
    () => bulkDeleteUploadedFiles(slug, selector),
  );
}

export async function getFilePreviewCommand(authz: AuthzContext, slug: string, fileId: string) {
  authz.require("read", "Collection");
  const preview = await loadUploadedFilePreview(slug, fileId);
  if (!preview) throw new Error(`file ${fileId} not found in collection ${slug}`);
  return preview;
}

export function uploadFileCommand(
  authz: AuthzContext,
  slug: string,
  file: File,
  authorityTier?: AuthorityTier,
  sensitivity?: SensitivityLevel,
) {
  authz.require("update", "Collection");
  return withAudit(
    {
      action: "file.upload.accept",
      ...actorFields(authz),
      targetType: "uploaded_file",
      params: {
        collectionSlug: slug,
        fileName: file.name,
        size: file.size,
        mimeType: file.type,
        ...(authorityTier ? { authorityTier } : {}),
        ...(sensitivity ? { sensitivity } : {}),
      },
    },
    () => performUpload(slug, file, { authorityTier, sensitivity }),
  );
}

export async function deleteFileCommand(authz: AuthzContext, slug: string, fileId: string) {
  authz.require("update", "Collection");
  const scoped = await loadUploadedFileScopedTo(slug, fileId);
  if (!scoped || !scoped.inCollection) {
    throw new Error(`file ${fileId} not found in collection ${slug}`);
  }
  return withAudit(
    {
      // No `admin.file.delete` in the vocabulary — bundle under collection
      // update with a subtype tag.
      action: "admin.collection.update",
      ...actorFields(authz),
      targetType: "uploaded_file",
      targetId: fileId,
      params: { subtype: "file.delete", collectionSlug: slug, fileId },
    },
    () => deleteUploadedFile(fileId),
  );
}

/**
 * Set an uploaded file's provenance/authority tier and re-tier its ingested
 * document — the per-file counterpart of `setSourceAuthorityTierCommand`
 * (files attach to collections directly, not through an editable data source).
 */
export async function setFileAuthorityTierCommand(
  authz: AuthzContext,
  slug: string,
  fileId: string,
  authorityTier: AuthorityTier,
) {
  authz.require("update", "Collection");
  const scoped = await loadUploadedFileScopedTo(slug, fileId);
  if (!scoped || !scoped.inCollection) {
    throw new Error(`file ${fileId} not found in collection ${slug}`);
  }
  return withAudit(
    {
      action: "admin.collection.update",
      ...actorFields(authz),
      targetType: "uploaded_file",
      targetId: fileId,
      params: { subtype: "file.authority-tier", collectionSlug: slug, fileId, authorityTier },
    },
    async () => {
      const res = await setUploadedFileClassification(fileId, { authorityTier });
      if (!res) throw new Error(`file ${fileId} not found`);
      return { fileId, authorityTier };
    },
  );
}

/**
 * Set an uploaded file's confidentiality tier and re-label its ingested
 * document. No re-embed — the clearance gate reads sensitivity live.
 */
export async function setFileSensitivityCommand(
  authz: AuthzContext,
  slug: string,
  fileId: string,
  sensitivity: SensitivityLevel,
) {
  authz.require("update", "Collection");
  const scoped = await loadUploadedFileScopedTo(slug, fileId);
  if (!scoped || !scoped.inCollection) {
    throw new Error(`file ${fileId} not found in collection ${slug}`);
  }
  return withAudit(
    {
      action: "admin.collection.update",
      ...actorFields(authz),
      targetType: "uploaded_file",
      targetId: fileId,
      params: { subtype: "file.sensitivity", collectionSlug: slug, fileId, sensitivity },
    },
    async () => {
      const res = await setUploadedFileClassification(fileId, { sensitivity });
      if (!res) throw new Error(`file ${fileId} not found`);
      return { fileId, sensitivity };
    },
  );
}

export async function reingestFileCommand(authz: AuthzContext, slug: string, fileId: string) {
  authz.require("update", "Collection");
  const scoped = await loadUploadedFileScopedTo(slug, fileId);
  if (!scoped || !scoped.inCollection) {
    throw new Error(`file ${fileId} not found in collection ${slug}`);
  }
  return withAudit(
    {
      action: "admin.collection.update",
      ...actorFields(authz),
      targetType: "uploaded_file",
      targetId: fileId,
      params: { subtype: "file.reingest", collectionSlug: slug, fileId },
    },
    async () => {
      await enqueueFileIngest(fileId);
      return { enqueued: true };
    },
  );
}
