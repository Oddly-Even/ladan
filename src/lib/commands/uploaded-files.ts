/**
 * Uploaded-file commands — shared controller for
 * `src/app/actions/uploaded-files.ts` and the management MCP tools. Binary
 * upload (`uploadFileCommand`) takes a `File` and is driven only by the web
 * action; the management MCP server exposes list / preview / delete / reingest.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import {
  deleteUploadedFile,
  listUploadedFilesForCollection,
  loadUploadedFilePreview,
  loadUploadedFileScopedTo,
} from "@/lib/files/uploaded-files";
import { enqueueFileIngest } from "@/lib/queue/file-ingest-queue";
import { performUpload } from "@/lib/files/upload";
import { actorFields } from "./audit";

export function listFilesForCollectionCommand(authz: AuthzContext, slug: string) {
  authz.require("read", "Collection");
  return listUploadedFilesForCollection(slug);
}

export async function getFilePreviewCommand(authz: AuthzContext, slug: string, fileId: string) {
  authz.require("read", "Collection");
  const preview = await loadUploadedFilePreview(slug, fileId);
  if (!preview) throw new Error(`file ${fileId} not found in collection ${slug}`);
  return preview;
}

export function uploadFileCommand(authz: AuthzContext, slug: string, file: File) {
  authz.require("update", "Collection");
  return withAudit(
    {
      action: "file.upload.accept",
      ...actorFields(authz),
      targetType: "uploaded_file",
      params: { collectionSlug: slug, fileName: file.name, size: file.size, mimeType: file.type },
    },
    () => performUpload(slug, file),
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
