"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  deleteFileCommand,
  getFilePreviewCommand,
  listFilesForCollectionCommand,
  reingestFileCommand,
  uploadFileCommand,
} from "@/lib/commands/uploaded-files";

export async function listFilesForCollectionAction(slug: string) {
  return listFilesForCollectionCommand(await authzFromSession(), slug);
}

export async function getFilePreviewAction(slug: string, fileId: string) {
  return getFilePreviewCommand(await authzFromSession(), slug, fileId);
}

/**
 * Session-auth upload path used by the in-app files panel dropzone. Server
 * actions transport FormData natively, so the client doesn't need to set
 * any auth headers — the session cookie is attached by Next automatically.
 * Multi-file upload is a client-side loop calling this once per file.
 */
export async function uploadFileAction(slug: string, formData: FormData) {
  const file = formData.get("file");
  if (!(file instanceof File)) {
    throw new Error("missing `file` form field");
  }
  const result = await uploadFileCommand(await authzFromSession(), slug, file);
  revalidatePath(`/collections/${slug}`);
  return result;
}

export async function deleteFileAction(slug: string, fileId: string) {
  const result = await deleteFileCommand(await authzFromSession(), slug, fileId);
  revalidatePath(`/collections/${slug}`);
  return result;
}

/**
 * Re-enqueue an already-uploaded file for ingestion. Useful when:
 *   - A previous ingest failed (file in `failed` status, S3 bytes are still
 *     there).
 *   - The operator changed the Collection's embedding model (existing files
 *     are now invisible until re-embedded).
 */
export async function reingestFileAction(slug: string, fileId: string) {
  const result = await reingestFileCommand(await authzFromSession(), slug, fileId);
  revalidatePath(`/collections/${slug}`);
  return result;
}
