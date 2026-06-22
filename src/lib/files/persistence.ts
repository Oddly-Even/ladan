/**
 * Persist an uploaded file's chunks. Writes to the uploaded-file branch of the
 * polymorphic `chunk` table (`uploadedFileId` set, plus locator metadata in
 * `pageRange` / `section`). These chunks are type `file` by construction.
 *
 * Embeddings are NOT written here — the cache-aware embedder has populated the
 * Tier-1 `embedding_cache`, and the reconcile worker copies vectors into the
 * per-(collection,type) Tier-2 tables keyed by `chunk.id`.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { chunk, sourceDocument } from "@/lib/db/schema";
import { inheritedAuthorityTier } from "@/lib/authority/sql";
import { inheritedSensitivity } from "@/lib/confidentiality/sql";
import type { AuthorityTier } from "@/lib/authority/tiers";
import type { SensitivityLevel } from "@/lib/confidentiality/levels";
import { maskConfigKey, piiColumns } from "@/lib/pii/scan";
import { getPiiSafeSet } from "@/lib/pii/safe-list";
import type { LocatedChunk } from "./chunk-with-locators";

export type PersistFileChunksInput = {
  uploadedFileId: string;
  collectionId?: string | null;
  dataSourceId?: string | null;
  fileName?: string;
  mimeType?: string;
  /** The unmodified original extraction markdown. */
  rawText?: string;
  /** Masked variant (the chunks' source), or null when masking changed nothing. */
  maskedText?: string | null;
  contentHash?: Buffer;
  chunks: LocatedChunk[];
  embeddingModelId: string;
  /**
   * Operator-assigned provenance tier for this upload (see
   * `src/lib/authority/tiers.ts`). Omit to inherit the owning data source's tier.
   */
  authorityTier?: AuthorityTier;
  /**
   * Operator-assigned confidentiality tier for this upload (see
   * `src/lib/confidentiality/levels.ts`). Omit to inherit the owning source's.
   */
  sensitivity?: SensitivityLevel;
};

export type PersistFileChunksResult = {
  chunksWritten: number;
};

export async function persistFileChunks(
  input: PersistFileChunksInput,
): Promise<PersistFileChunksResult> {
  return db.transaction(async (tx) => {
    let sourceDocumentId: string | undefined;
    if (
      input.collectionId &&
      input.dataSourceId &&
      input.fileName &&
      input.mimeType &&
      input.rawText &&
      input.contentHash
    ) {
      // Manual uploads carry no publish/modify signal — effective_date falls
      // back to the write time so the document still sorts/filters by recency.
      const now = new Date();
      const effectiveDate = now;
      // The legacy uploadedFileId-only branch below has no source_document row,
      // so there is nowhere to store PII flags for it.
      const pii = piiColumns(input.rawText, await getPiiSafeSet());
      const maskedText = input.maskedText ?? null;
      const piiMaskConfig = maskConfigKey();
      const [doc] = await tx
        .insert(sourceDocument)
        .values({
          collectionId: input.collectionId,
          dataSourceId: input.dataSourceId,
          kind: "manual_upload",
          externalId: input.uploadedFileId,
          title: input.fileName,
          uri: null,
          mimeType: input.mimeType,
          rawText: input.rawText,
          maskedText,
          piiMaskConfig,
          metadata: { legacy: { uploadedFileId: input.uploadedFileId } },
          contentHash: input.contentHash,
          status: "ready",
          error: null,
          embeddingModelId: input.embeddingModelId,
          updatedAt: now,
          indexedAt: now,
          effectiveDate,
          authorityTier: input.authorityTier ?? inheritedAuthorityTier(input.dataSourceId),
          sensitivity: input.sensitivity ?? inheritedSensitivity(input.dataSourceId),
          ...pii,
        })
        .onConflictDoUpdate({
          target: [sourceDocument.dataSourceId, sourceDocument.externalId],
          set: {
            kind: "manual_upload",
            title: input.fileName,
            uri: null,
            mimeType: input.mimeType,
            rawText: input.rawText,
            maskedText,
            piiMaskConfig,
            metadata: { legacy: { uploadedFileId: input.uploadedFileId } },
            contentHash: input.contentHash,
            status: "ready",
            error: null,
            embeddingModelId: input.embeddingModelId,
            updatedAt: now,
            indexedAt: now,
            effectiveDate,
            // Only an explicit per-upload tier is rewritten on re-ingest; an
            // inherited tier is left to the source-level re-tier path.
            ...(input.authorityTier ? { authorityTier: input.authorityTier } : {}),
            ...(input.sensitivity ? { sensitivity: input.sensitivity } : {}),
            ...pii,
          },
        })
        .returning({ id: sourceDocument.id });
      if (!doc) throw new Error("source_document upsert returned no row");
      sourceDocumentId = doc.id;
    }

    // Safe re-ingestion: drop any prior chunks for this file (their
    // chunk_embedding rows cascade via the FK).
    await tx
      .delete(chunk)
      .where(
        sourceDocumentId
          ? sql`${chunk.sourceDocumentId} = ${sourceDocumentId} AND ${chunk.embeddingModelId} = ${input.embeddingModelId}`
          : sql`${chunk.uploadedFileId} = ${input.uploadedFileId} AND ${chunk.embeddingModelId} = ${input.embeddingModelId}`,
      );

    if (input.chunks.length === 0) {
      return { chunksWritten: 0 };
    }

    const chunkRows = await tx
      .insert(chunk)
      .values(
        input.chunks.map((c, idx) => ({
          uploadedFileId: sourceDocumentId ? null : input.uploadedFileId,
          sourceDocumentId: sourceDocumentId ?? null,
          embeddingModelId: input.embeddingModelId,
          chunkNo: idx,
          text: c.text,
          pageRange: c.pageRange ?? null,
          section: c.section ?? null,
        })),
      )
      .returning({ id: chunk.id, chunkNo: chunk.chunkNo });

    return { chunksWritten: chunkRows.length };
  });
}
