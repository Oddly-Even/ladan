"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  bulkDeleteFilesCommand,
  deleteFileCommand,
  getFilePreviewCommand,
  listFilesPageCommand,
  reingestFileCommand,
  setFileAuthorityTierCommand,
  setFileSensitivityCommand,
  uploadFileCommand,
} from "@/lib/commands/uploaded-files";
import {
  BulkDeleteFilesSelectorSchema,
  type BulkDeleteFilesSelector,
} from "@/lib/schemas/uploaded-file";
import { AUTHORITY_TIERS, type AuthorityTier } from "@/lib/authority/tiers";
import { SENSITIVITY_LEVELS, type SensitivityLevel } from "@/lib/confidentiality/levels";

/** Returns one page of files plus the collection's total count for pagination. */
export async function listFilesForCollectionAction(
  slug: string,
  opts?: { limit?: number; offset?: number },
) {
  return listFilesPageCommand(await authzFromSession(), slug, opts);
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
  const tierRaw = formData.get("authorityTier");
  const authorityTier =
    typeof tierRaw === "string" && (AUTHORITY_TIERS as readonly string[]).includes(tierRaw)
      ? (tierRaw as AuthorityTier)
      : undefined;
  const sensitivityRaw = formData.get("sensitivity");
  const sensitivity =
    typeof sensitivityRaw === "string" &&
    (SENSITIVITY_LEVELS as readonly string[]).includes(sensitivityRaw)
      ? (sensitivityRaw as SensitivityLevel)
      : undefined;
  const result = await uploadFileCommand(
    await authzFromSession(),
    slug,
    file,
    authorityTier,
    sensitivity,
  );
  revalidatePath(`/collections/${slug}`);
  return result;
}

export async function deleteFileAction(slug: string, fileId: string) {
  const result = await deleteFileCommand(await authzFromSession(), slug, fileId);
  revalidatePath(`/collections/${slug}`);
  return result;
}

/**
 * Bulk delete in one request + one audit row. `selector` is either an explicit
 * id list or "all except these" (the select-all-across-pages mode).
 */
export async function bulkDeleteFilesAction(slug: string, selector: BulkDeleteFilesSelector) {
  const parsed = BulkDeleteFilesSelectorSchema.parse(selector);
  const result = await bulkDeleteFilesCommand(await authzFromSession(), slug, parsed);
  revalidatePath(`/collections/${slug}`);
  return result;
}

/** Set an uploaded file's provenance/authority tier (re-tiers its document). */
export async function setFileAuthorityTierAction(
  slug: string,
  fileId: string,
  authorityTier: string,
) {
  if (!(AUTHORITY_TIERS as readonly string[]).includes(authorityTier)) {
    throw new Error(`invalid authority tier: ${authorityTier}`);
  }
  const result = await setFileAuthorityTierCommand(
    await authzFromSession(),
    slug,
    fileId,
    authorityTier as AuthorityTier,
  );
  revalidatePath(`/collections/${slug}`);
  return result;
}

/** Set an uploaded file's confidentiality tier (re-labels its document). */
export async function setFileSensitivityAction(slug: string, fileId: string, sensitivity: string) {
  if (!(SENSITIVITY_LEVELS as readonly string[]).includes(sensitivity)) {
    throw new Error(`invalid sensitivity level: ${sensitivity}`);
  }
  const result = await setFileSensitivityCommand(
    await authzFromSession(),
    slug,
    fileId,
    sensitivity as SensitivityLevel,
  );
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
