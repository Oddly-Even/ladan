"use server";

import { revalidatePath } from "next/cache";
import { requireCan } from "@/lib/auth/authz";
import {
  deleteUploadedFile,
  listUploadedFilesForCollection,
  loadUploadedFilePreview,
  loadUploadedFileScopedTo,
} from "@/lib/files/uploaded-files";
import { enqueueFileIngest } from "@/lib/queue/file-ingest-queue";
import { performUpload } from "@/lib/files/upload";
import { withAudit } from "@/lib/audit/audited";

export async function listFilesForCollectionAction(slug: string) {
  await requireCan("read", "Collection");
  return listUploadedFilesForCollection(slug);
}

export async function getFilePreviewAction(slug: string, fileId: string) {
  await requireCan("read", "Collection");
  const preview = await loadUploadedFilePreview(slug, fileId);
  if (!preview) throw new Error(`file ${fileId} not found in collection ${slug}`);
  return preview;
}

/**
 * Session-auth upload path used by the in-app `UploadFileDialog`. Server
 * actions transport FormData natively, so the dialog doesn't need to set
 * any auth headers — the session cookie is attached by Next automatically.
 */
export async function uploadFileAction(slug: string, formData: FormData) {
  await requireCan("update", "Collection");
  const file = formData.get("file");
  if (!(file instanceof File)) {
    throw new Error("missing `file` form field");
  }
  return withAudit(
    {
      action: "file.upload.accept",
      targetType: "uploaded_file",
      params: {
        collectionSlug: slug,
        fileName: file.name,
        size: file.size,
        mimeType: file.type,
      },
    },
    async () => {
      const result = await performUpload(slug, file);
      revalidatePath(`/collections/${slug}`);
      return result;
    },
  );
}

export async function deleteFileAction(slug: string, fileId: string) {
  await requireCan("update", "Collection");
  const scoped = await loadUploadedFileScopedTo(slug, fileId);
  if (!scoped || !scoped.inCollection) {
    throw new Error(`file ${fileId} not found in collection ${slug}`);
  }
  return withAudit(
    {
      // No `admin.file.delete` in the vocabulary — bundle under collection
      // update with a subtype tag.
      action: "admin.collection.update",
      targetType: "uploaded_file",
      targetId: fileId,
      params: { subtype: "file.delete", collectionSlug: slug, fileId },
    },
    async () => {
      const result = await deleteUploadedFile(fileId);
      revalidatePath(`/collections/${slug}`);
      return result;
    },
  );
}

/**
 * Re-enqueue an already-uploaded file for ingestion. Useful when:
 *   - A previous ingest failed (file in `failed` status, S3 bytes are still
 *     there).
 *   - The operator changed the Collection's embedding model (existing files
 *     are now invisible until re-embedded).
 */
export async function reingestFileAction(slug: string, fileId: string) {
  await requireCan("update", "Collection");
  const scoped = await loadUploadedFileScopedTo(slug, fileId);
  if (!scoped || !scoped.inCollection) {
    throw new Error(`file ${fileId} not found in collection ${slug}`);
  }
  return withAudit(
    {
      action: "admin.collection.update",
      targetType: "uploaded_file",
      targetId: fileId,
      params: { subtype: "file.reingest", collectionSlug: slug, fileId },
    },
    async () => {
      await enqueueFileIngest(fileId);
      revalidatePath(`/collections/${slug}`);
      return { enqueued: true };
    },
  );
}
