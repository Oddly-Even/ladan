/**
 * Persist a file's chunks + embeddings. Mirrors the shape of
 * `src/lib/indexer/persistence.ts` (`persistPage`) but writes to the file
 * branch of the polymorphic `chunk` table (`uploadedFileId` set, `pageId`
 * null, plus locator metadata in `pageRange` / `section`).
 *
 * Single transaction:
 *   1. Delete any prior chunks for this uploaded_file (safe re-ingest).
 *   2. Insert new `chunk` rows.
 *   3. Insert into `chunk_embedding_{dim}` (same physical tables crawl
 *      content uses — the chunk-embedding tables are source-agnostic via
 *      their FK to `chunk.id`).
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { chunk } from "@/lib/db/schema";
import { tableNameForDim } from "@/lib/db/chunk-embedding-tables";
import type { LocatedChunk } from "./chunk-with-locators";

export type PersistFileChunksInput = {
  uploadedFileId: string;
  chunks: LocatedChunk[];
  embeddings: number[][];
  embeddingModelId: string;
  dim: number;
};

export type PersistFileChunksResult = {
  chunksWritten: number;
};

export async function persistFileChunks(
  input: PersistFileChunksInput,
): Promise<PersistFileChunksResult> {
  if (input.chunks.length !== input.embeddings.length) {
    throw new Error(
      `chunks/embeddings length mismatch: ${input.chunks.length} vs ${input.embeddings.length}`,
    );
  }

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

    chunkRows.sort((a, b) => a.chunkNo - b.chunkNo);

    const tableName = tableNameForDim(input.dim);
    const rows = chunkRows.map((c, i) => {
      const emb = input.embeddings[i];
      if (!emb) throw new Error(`missing embedding for chunk ${i}`);
      const embLiteral = "[" + emb.join(",") + "]";
      return sql`(${c.id}::uuid, ${input.embeddingModelId}::uuid, ${embLiteral}::vector)`;
    });

    await tx.execute(sql`
      INSERT INTO ${sql.raw(`"${tableName}"`)} (chunk_id, embedding_model_id, embedding)
      VALUES ${sql.join(rows, sql`, `)}
    `);

    return { chunksWritten: chunkRows.length };
  });
}
