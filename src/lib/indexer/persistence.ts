/**
 * Two-phase persistence: the slow/external work (HTTP fetch, hashing,
 * chunking, embedding) happens *outside* the transaction. Once we have a
 * page's content hash + new chunk vectors, this module opens a short
 * transaction to upsert the row, replace its chunks, and insert into
 * `chunk_embedding_{dim}` — all in <100ms typically.
 *
 * `chunk_embedding_{dim}` rows cascade-delete via the FK to `chunk(id)`
 * (see `chunk-embedding-tables.ts`), so we just delete chunks; embeddings
 * follow.
 */
import { and, eq, notInArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { chunk, page, pagePlatform } from "@/lib/db/schema";
import { tableNameForDim } from "@/lib/db/chunk-embedding-tables";
import type { DetectorMatch } from "@/lib/crawler/detectors";

export type PersistInput = {
  page: {
    url: string;
    title: string | null;
    rawText: string;
    contentHash: Buffer;
    /** Last response ETag; persisted for the next refresh's `If-None-Match`. */
    etag: string | null;
    /** Last response Last-Modified header (raw HTTP-date string). */
    lastModified: string | null;
    /**
     * Structured per-page record from a specialised crawler. The caller must
     * fold this into `contentHash` so a metadata-only change (e.g. a category
     * rename in Open ePlatform) re-triggers chunk replacement.
     */
    metadata?: Record<string, unknown> | null;
  };
  chunks: string[];
  embeddings: number[][];
  embeddingModelId: string;
  dim: number;
  /**
   * Skip the content-hash short-circuit and always re-chunk + re-embed,
   * even when the existing row's hash matches. Set by manual "Tvinga
   * om-crawl" runs (`force: true` at the run level), the typical use
   * being to roll forward when the chunking/embedding pipeline itself
   * changed (e.g. new title prefix, new chunk size) without page text
   * having changed.
   */
  force?: boolean;
};

export type PersistResult = {
  pageId: string;
  contentChanged: boolean;
  isNew: boolean;
  chunksWritten: number;
};

export async function persistPage(input: PersistInput): Promise<PersistResult> {
  if (input.chunks.length !== input.embeddings.length) {
    throw new Error(
      `chunks/embeddings length mismatch: ${input.chunks.length} vs ${input.embeddings.length}`,
    );
  }

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: page.id, contentHash: page.contentHash })
      .from(page)
      .where(eq(page.url, input.page.url))
      .limit(1);

    let pageId: string;
    let contentChanged: boolean;

    let isNew = false;

    if (!existing) {
      const [inserted] = await tx
        .insert(page)
        .values({
          url: input.page.url,
          title: input.page.title,
          rawText: input.page.rawText,
          contentHash: input.page.contentHash,
          metadata: input.page.metadata ?? null,
          fetchedAt: new Date(),
          etag: input.page.etag,
          lastModified: input.page.lastModified,
        })
        .returning({ id: page.id });
      if (!inserted) throw new Error("insert returned no row");
      pageId = inserted.id;
      contentChanged = true;
      isNew = true;
    } else if (input.force || !existing.contentHash.equals(input.page.contentHash)) {
      await tx
        .update(page)
        .set({
          title: input.page.title,
          rawText: input.page.rawText,
          contentHash: input.page.contentHash,
          metadata: input.page.metadata ?? null,
          fetchedAt: new Date(),
          etag: input.page.etag,
          lastModified: input.page.lastModified,
        })
        .where(eq(page.id, existing.id));
      pageId = existing.id;
      contentChanged = true;
    } else {
      // Content unchanged but we still got a 200 — refresh the cache hints
      // and fetched_at so the next refresh can short-circuit via 304.
      await tx
        .update(page)
        .set({
          fetchedAt: new Date(),
          etag: input.page.etag,
          lastModified: input.page.lastModified,
        })
        .where(eq(page.id, existing.id));
      pageId = existing.id;
      contentChanged = false;
    }

    const tableName = tableNameForDim(input.dim);
    const tableSql = sql.raw(`"${tableName}"`);

    // Each model owns its own chunks. Check if this model already has
    // chunks for this page — if content is unchanged and chunks exist, skip.
    if (!contentChanged) {
      const [existing_chunk] = await tx
        .select({ id: chunk.id })
        .from(chunk)
        .where(
          sql`${chunk.pageId} = ${pageId} AND ${chunk.embeddingModelId} = ${input.embeddingModelId}`,
        )
        .limit(1);
      if (existing_chunk) {
        return { pageId, contentChanged: false, isNew, chunksWritten: 0 };
      }
    }

    // Delete this model's old chunks (cascade-deletes its embeddings).
    // Other models' chunks are untouched.
    await tx
      .delete(chunk)
      .where(
        sql`${chunk.pageId} = ${pageId} AND ${chunk.embeddingModelId} = ${input.embeddingModelId}`,
      );

    if (input.chunks.length === 0) {
      return { pageId, contentChanged, isNew, chunksWritten: 0 };
    }

    const chunkRows = await tx
      .insert(chunk)
      .values(
        input.chunks.map((text, idx) => ({
          pageId,
          embeddingModelId: input.embeddingModelId,
          chunkNo: idx,
          text,
        })),
      )
      .returning({ id: chunk.id, chunkNo: chunk.chunkNo });

    chunkRows.sort((a, b) => a.chunkNo - b.chunkNo);

    if (chunkRows.length !== input.embeddings.length) {
      throw new Error(
        `chunk/embedding count mismatch: ${chunkRows.length} chunks vs ${input.embeddings.length} embeddings`,
      );
    }

    const rows = chunkRows.map((c, i) => {
      const emb = input.embeddings[i];
      if (!emb) throw new Error(`missing embedding for chunk ${i}`);
      const embLiteral = "[" + emb.join(",") + "]";
      return sql`(${c.id}::uuid, ${input.embeddingModelId}::uuid, ${embLiteral}::vector)`;
    });

    await tx.execute(sql`
      INSERT INTO ${tableSql} (chunk_id, embedding_model_id, embedding)
      VALUES ${sql.join(rows, sql`, `)}
    `);

    return { pageId, contentChanged, isNew, chunksWritten: chunkRows.length };
  });
}

/**
 * Mirror the per-page detector matches from `runDetectors` into the
 * `page_platform` table. Called by `process-run.ts` once we know the
 * `pageId` for a successfully-processed page.
 *
 * Strategy: upsert all matching rows (preserves `first_seen_at` from
 * the existing row, refreshes `last_seen_at`), then DELETE any rows
 * for this page whose detector_id isn't in the new set. Net effect:
 * the table reflects the platforms detected on the most recent crawl,
 * with stable "first seen" history.
 *
 * Empty `matches` is the common case (most generic pages match no
 * detector). We still issue a single DELETE so rows from a previous
 * crawl that no longer fire get cleaned up.
 */
export async function upsertPagePlatforms(pageId: string, matches: DetectorMatch[]): Promise<void> {
  const detectorIds = matches.map((m) => m.detectorId);

  if (matches.length > 0) {
    await db
      .insert(pagePlatform)
      .values(
        matches.map((m) => ({
          pageId,
          detectorId: m.detectorId,
          confidence: m.confidence,
          evidence: { evidence: m.evidence, ...(m.metadata ? { metadata: m.metadata } : {}) },
        })),
      )
      .onConflictDoUpdate({
        target: [pagePlatform.pageId, pagePlatform.detectorId],
        set: {
          confidence: sql.raw(`excluded.confidence`),
          evidence: sql.raw(`excluded.evidence`),
          lastSeenAt: sql`now()`,
        },
      });
  }

  // Prune stale matches (detectors that fired previously but not this run).
  await db
    .delete(pagePlatform)
    .where(
      and(
        eq(pagePlatform.pageId, pageId),
        detectorIds.length > 0 ? notInArray(pagePlatform.detectorId, detectorIds) : undefined,
      ),
    );
}

// ---------------------------------------------------------------------------
// File-page persistence (crawled files — PDF, DOCX, etc.)
// ---------------------------------------------------------------------------

export type LocatedChunk = {
  text: string;
  pageRange?: string | null;
  section?: string | null;
};

export type PersistFilePageInput = {
  page: {
    url: string;
    title: string | null;
    rawText: string;
    contentHash: Buffer;
    mimeType: string;
    linkedFromUrl: string;
    linkedFromTitle: string | null;
    etag: string | null;
    lastModified: string | null;
  };
  chunks: LocatedChunk[];
  embeddings: number[][];
  embeddingModelId: string;
  dim: number;
  force?: boolean;
};

export async function persistFilePage(input: PersistFilePageInput): Promise<PersistResult> {
  if (input.chunks.length !== input.embeddings.length) {
    throw new Error(
      `chunks/embeddings length mismatch: ${input.chunks.length} vs ${input.embeddings.length}`,
    );
  }

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: page.id, contentHash: page.contentHash })
      .from(page)
      .where(eq(page.url, input.page.url))
      .limit(1);

    let pageId: string;
    let contentChanged: boolean;

    const pageValues = {
      title: input.page.title,
      rawText: input.page.rawText,
      contentHash: input.page.contentHash,
      mimeType: input.page.mimeType,
      linkedFromUrl: input.page.linkedFromUrl,
      linkedFromTitle: input.page.linkedFromTitle,
      fetchedAt: new Date(),
      etag: input.page.etag,
      lastModified: input.page.lastModified,
    };

    let isNew = false;

    if (!existing) {
      const [inserted] = await tx
        .insert(page)
        .values({ url: input.page.url, ...pageValues })
        .returning({ id: page.id });
      if (!inserted) throw new Error("insert returned no row");
      pageId = inserted.id;
      contentChanged = true;
      isNew = true;
    } else if (input.force || !existing.contentHash.equals(input.page.contentHash)) {
      await tx.update(page).set(pageValues).where(eq(page.id, existing.id));
      pageId = existing.id;
      contentChanged = true;
    } else {
      await tx
        .update(page)
        .set({
          fetchedAt: new Date(),
          etag: input.page.etag,
          lastModified: input.page.lastModified,
          linkedFromUrl: input.page.linkedFromUrl,
          linkedFromTitle: input.page.linkedFromTitle,
        })
        .where(eq(page.id, existing.id));
      pageId = existing.id;
      contentChanged = false;
    }

    const tableName = tableNameForDim(input.dim);
    const tableSql = sql.raw(`"${tableName}"`);

    if (!contentChanged) {
      const [existing_chunk] = await tx
        .select({ id: chunk.id })
        .from(chunk)
        .where(
          sql`${chunk.pageId} = ${pageId} AND ${chunk.embeddingModelId} = ${input.embeddingModelId}`,
        )
        .limit(1);
      if (existing_chunk) {
        return { pageId, contentChanged: false, isNew, chunksWritten: 0 };
      }
    }

    await tx
      .delete(chunk)
      .where(
        sql`${chunk.pageId} = ${pageId} AND ${chunk.embeddingModelId} = ${input.embeddingModelId}`,
      );

    if (input.chunks.length === 0) {
      return { pageId, contentChanged, isNew, chunksWritten: 0 };
    }

    const chunkRows = await tx
      .insert(chunk)
      .values(
        input.chunks.map((c, idx) => ({
          pageId,
          embeddingModelId: input.embeddingModelId,
          chunkNo: idx,
          text: c.text,
          pageRange: c.pageRange ?? null,
          section: c.section ?? null,
        })),
      )
      .returning({ id: chunk.id, chunkNo: chunk.chunkNo });

    chunkRows.sort((a, b) => a.chunkNo - b.chunkNo);

    if (chunkRows.length !== input.embeddings.length) {
      throw new Error(
        `chunk/embedding count mismatch: ${chunkRows.length} chunks vs ${input.embeddings.length} embeddings`,
      );
    }

    const rows = chunkRows.map((c, i) => {
      const emb = input.embeddings[i];
      if (!emb) throw new Error(`missing embedding for chunk ${i}`);
      const embLiteral = "[" + emb.join(",") + "]";
      return sql`(${c.id}::uuid, ${input.embeddingModelId}::uuid, ${embLiteral}::vector)`;
    });

    await tx.execute(sql`
      INSERT INTO ${tableSql} (chunk_id, embedding_model_id, embedding)
      VALUES ${sql.join(rows, sql`, `)}
    `);

    return { pageId, contentChanged, isNew, chunksWritten: chunkRows.length };
  });
}
