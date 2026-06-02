/**
 * Image-asset store for the file-ingest pipeline. Extractors (DOCX/PDF/markdown)
 * receive an `ImageSink` on their context and call `store()` for each image they
 * pull out of a document; the sink uploads the bytes to S3, records a
 * `file_asset` row (deduped by content hash within the owning file), and returns
 * the stable signed URL to bake into the markdown. Extractors never touch S3 or
 * the database directly — only this sink — which keeps them pure and lets tests
 * inject an in-memory fake (`createMemoryImageSink`).
 */
import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { fileAsset } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import { signAssetUrl } from "./asset-url";
import { extForImageMime, s3Storage, storageKeyForAsset } from "./storage";

export type StoreImageInput = {
  bytes: Buffer;
  mimeType: string;
  /** Original reference for debugging — docx rel name, remote URL, or `pdf:page-N`. */
  sourceRef?: string;
};

export type ImageSink = {
  store(input: StoreImageInput): Promise<{ url: string; assetId: string }>;
};

/**
 * Production sink for one uploaded file. Content-addresses each image, dedups
 * on `(uploadedFileId, contentHash)`, and serves a signed `/api/assets/{id}`
 * URL. `parentStorageKey` is the owning file's S3 key — the asset key is
 * derived as a sibling so collection- and MCP-scoped files land in the right
 * subtree automatically.
 */
export function createImageSink(opts: {
  uploadedFileId: string;
  parentStorageKey: string;
}): ImageSink {
  return {
    async store({ bytes, mimeType, sourceRef }) {
      const contentHash = createHash("sha256").update(bytes).digest();
      // Self-describing extension so a search-time `resource_link` can carry an
      // accurate `image/*` mimeType without a DB lookup or a re-sign.
      const ext = extForImageMime(mimeType);

      const [existing] = await db
        .select({ id: fileAsset.id })
        .from(fileAsset)
        .where(
          and(
            eq(fileAsset.uploadedFileId, opts.uploadedFileId),
            eq(fileAsset.contentHash, contentHash),
          ),
        )
        .limit(1);
      if (existing) {
        return { url: signAssetUrl(existing.id, { ext }), assetId: existing.id };
      }

      const storageKey = storageKeyForAsset(
        opts.parentStorageKey,
        contentHash.toString("hex"),
        mimeType,
      );
      // Content-addressed key → put is idempotent even if a concurrent image
      // with identical bytes races us; put before insert so the row never
      // points at a missing object.
      await s3Storage().put(storageKey, bytes, mimeType);

      const [inserted] = await db
        .insert(fileAsset)
        .values({
          uploadedFileId: opts.uploadedFileId,
          contentHash,
          mimeType,
          storageKey,
          sizeBytes: bytes.byteLength,
          sourceRef: sourceRef ?? null,
        })
        .onConflictDoNothing({ target: [fileAsset.uploadedFileId, fileAsset.contentHash] })
        .returning({ id: fileAsset.id });

      if (inserted) return { url: signAssetUrl(inserted.id, { ext }), assetId: inserted.id };

      // Lost the insert race to a concurrent identical image — re-read its id.
      const [raced] = await db
        .select({ id: fileAsset.id })
        .from(fileAsset)
        .where(
          and(
            eq(fileAsset.uploadedFileId, opts.uploadedFileId),
            eq(fileAsset.contentHash, contentHash),
          ),
        )
        .limit(1);
      if (!raced) throw new Error("file_asset insert conflicted but row not found");
      return { url: signAssetUrl(raced.id, { ext }), assetId: raced.id };
    },
  };
}

/**
 * Read the S3 keys of every image asset belonging to the given uploaded files.
 * Call this BEFORE deleting the `uploaded_file` rows — the FK cascade removes
 * the `file_asset` rows, so the keys must be captured first.
 */
export async function assetStorageKeysForFiles(fileIds: string[]): Promise<string[]> {
  if (fileIds.length === 0) return [];
  const rows = await db
    .select({ storageKey: fileAsset.storageKey })
    .from(fileAsset)
    .where(inArray(fileAsset.uploadedFileId, fileIds));
  return rows.map((r) => r.storageKey);
}

/**
 * Best-effort delete of asset S3 objects. Mirrors the file-object cleanup
 * posture: never throw on an S3 error — an orphan object is bounded and
 * recoverable; a lost DB row is not. Pass keys obtained from
 * `assetStorageKeysForFiles` (captured before the row delete).
 */
export async function deleteAssetObjects(keys: string[]): Promise<void> {
  for (const key of keys) {
    try {
      await s3Storage().delete(key);
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err), storageKey: key },
        "asset cleanup: s3 delete failed; orphan object left behind",
      );
    }
  }
}

/**
 * Convenience for the unconditional delete paths (`deleteUploadedFile`, TTL
 * cleanup) where the rows are guaranteed to be removed: capture the asset keys
 * and delete the objects in one call. Run it BEFORE the row delete.
 */
export async function deleteAssetObjectsForFiles(fileIds: string[]): Promise<void> {
  await deleteAssetObjects(await assetStorageKeysForFiles(fileIds));
}
