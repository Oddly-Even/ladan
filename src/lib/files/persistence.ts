/**
 * Persist an uploaded file's chunks. Mirrors `persistPage` but writes to the
 * file branch of the polymorphic `chunk` table (`uploadedFileId` set, `pageId`
 * null, plus locator metadata in `pageRange` / `section`). These chunks are
 * type `file` by construction (their owner is an `uploaded_file`, not a page).
 *
 * Embeddings are NOT written here — the cache-aware embedder has populated the
 * Tier-1 `embedding_cache`, and the reconcile worker copies vectors into the
 * per-(collection,type) Tier-2 tables keyed by `chunk.id`.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { chunk } from "@/lib/db/schema";
import type { LocatedChunk } from "./chunk-with-locators";

export type PersistFileChunksInput = {
  uploadedFileId: string;
  chunks: LocatedChunk[];
  embeddingModelId: string;
};

export type PersistFileChunksResult = {
  chunksWritten: number;
};

export async function persistFileChunks(
  input: PersistFileChunksInput,
): Promise<PersistFileChunksResult> {
  return db.transaction(async (tx) => {
    // Safe re-ingestion: drop any prior chunks for this file (their
    // chunk_embedding rows cascade via the FK).
    await tx
      .delete(chunk)
      .where(
        sql`${chunk.uploadedFileId} = ${input.uploadedFileId} AND ${chunk.embeddingModelId} = ${input.embeddingModelId}`,
      );

    if (input.chunks.length === 0) {
      return { chunksWritten: 0 };
    }

    const chunkRows = await tx
      .insert(chunk)
      .values(
        input.chunks.map((c, idx) => ({
          pageId: null,
          uploadedFileId: input.uploadedFileId,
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
