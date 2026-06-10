/**
 * Embedding-model migration engine — the per-collection primitive behind the
 * bulk "retire model A → model B" operator action.
 *
 * The schema is built for model coexistence (chunk keyed by
 * `(owner, embedding_model_id, chunk_no)`, `ce_*` tables per
 * `(collection, model, dim, type)`, `embedding_cache` per `model_key`), so a
 * migration never disturbs the live model. The steps:
 *
 *   begin    → insert a `building` membership row for B so reconcile keeps B's
 *              tables (reconcile-tuple.ts validates against the membership set).
 *   backfill → produce B's chunk rows + fill the Tier-1 cache for B. By default
 *              this RE-EMBEDS the collection's existing chunk TEXTS under B
 *              (copying chunk rows verbatim — text, locators, chunk_no), so the
 *              migration changes only the embedding model, not the chunking,
 *              and file page/section locators + e_service extra-field chunks
 *              are preserved exactly. Only when B's `chunkSize` is SMALLER than
 *              A's (an A-sized chunk might overflow B's context) do we re-split
 *              the stored `raw_text` / `extracted_markdown` with B's params —
 *              there file locators degrade to document-level and e_service
 *              extra-field chunks are not reconstructed.
 *   reconcile → enqueue B's tuples; the reconcile worker copies vectors from
 *              Tier-1 into B's `ce_*` tables. Tabular files (csv/xlsx) carry no
 *              chunks/embeddings and are skipped throughout.
 *   verify   → B's chunk count == rows across B's `ce_*` tables (cache misses
 *              self-re-enqueue, so this converges).
 *   cutover  → one txn: flip the pin to B, mark A `retained` + B `active`, and
 *              update the denormalized `embedding_model_id` stamps. B's tables
 *              are already warm → search has no empty window.
 *   rollback → reverse the cutover (A active, B building) while A is retained.
 *   cleanup  → drop A's `ce_*` tables + chunk rows + membership, after which A
 *              has zero usage and is deletable.
 */
import { and, eq, gt, or, sql } from "drizzle-orm";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import { db } from "@/lib/db/client";
import {
  chunk,
  collection,
  collectionEmbeddingModel,
  embeddingModel,
  providerCredential,
  sourceDocument,
  uploadedFile,
} from "@/lib/db/schema";
import {
  derivedTableName,
  dropDerivedTable,
  tableExists,
  PAGE_TYPES,
  type PageType,
} from "@/lib/db/chunk-embedding-tables";
import { splitText } from "@/lib/indexer/chunking";
import { embedAllCached } from "@/lib/indexer/embed-cached";
import { chunkHeaderLabel } from "@/lib/indexer/embed-persist";
import { indexedTextSql } from "@/lib/pii/list";
import { enqueueReconcileForModel } from "@/lib/reconcile/enqueue";
import { embeddingModelForCredential } from "@/lib/providers/ai-sdk-factory";
import { loadProviderCredential } from "@/lib/providers/credentials";
import type { ProviderKind } from "@/lib/usage/types";
import { rowToEmbeddingPricing } from "@/lib/usage/pricing";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { logger } from "@/lib/logger";

export type EmbeddingModelRow = typeof embeddingModel.$inferSelect;

const log = logger.child({ mod: "migrate" });

/** How many chunk texts to embed per Tier-1 fill batch (bounds memory). */
const EMBED_BATCH = 256;

export type MigrateDeps = {
  /** Inject a deterministic embedder in tests (mirrors process-file-ingest). */
  embeddingModelFactory?: (credentialId: string, modelName: string) => Promise<EmbeddingModelV3>;
  /** Progress callback — called with the running count of B chunks embedded. */
  onProgress?: (chunksDone: number) => Promise<void> | void;
};

export async function loadEmbeddingModelRow(id: string): Promise<EmbeddingModelRow> {
  const [row] = await db.select().from(embeddingModel).where(eq(embeddingModel.id, id)).limit(1);
  if (!row) throw new Error(`embedding_model ${id} not found`);
  return row;
}

async function resolveEmbedder(
  model: EmbeddingModelRow,
  deps: MigrateDeps,
): Promise<EmbeddingModelV3> {
  if (deps.embeddingModelFactory) {
    return deps.embeddingModelFactory(model.providerCredentialId, model.modelName);
  }
  const cred = await loadProviderCredential(model.providerCredentialId);
  if (!cred) throw new Error(`provider_credential ${model.providerCredentialId} not found`);
  return embeddingModelForCredential(cred, model.modelName);
}

/**
 * Step 1 — register B as a `building` member of the collection so reconcile
 * keeps the tables we are about to fill. No-op if B is already a member (e.g.
 * a resumed migration).
 */
export async function beginCollectionMigration(
  collectionId: string,
  toModelId: string,
): Promise<void> {
  await db
    .insert(collectionEmbeddingModel)
    .values({ collectionId, embeddingModelId: toModelId, role: "building" })
    .onConflictDoNothing();
}

/**
 * Step 2 — produce B's chunk rows and fill the Tier-1 cache for B. Returns the
 * number of B chunks embedded. Idempotent: chunk inserts use ON CONFLICT DO
 * NOTHING on the per-owner unique indexes, and `embedAllCached` skips cache
 * hits — so a re-run after interruption resumes cheaply.
 */
export async function backfillCollection(
  collectionId: string,
  fromModel: EmbeddingModelRow,
  toModel: EmbeddingModelRow,
  deps: MigrateDeps = {},
): Promise<number> {
  const canCopy = toModel.chunkSize >= fromModel.chunkSize;
  if (canCopy) {
    await copyChunkRows(collectionId, fromModel.id, toModel.id);
  } else {
    log.info(
      { collectionId, fromChunkSize: fromModel.chunkSize, toChunkSize: toModel.chunkSize },
      "target chunkSize smaller than source; re-splitting stored text (locators degrade)",
    );
    await resplitChunkRows(collectionId, toModel);
  }

  const embedder = await resolveEmbedder(toModel, deps);
  const providerKind = await loadProviderKind(toModel.providerCredentialId);
  return embedCollectionChunks(collectionId, toModel, embedder, providerKind, deps);
}

async function loadProviderKind(credentialId: string): Promise<ProviderKind> {
  const [row] = await db
    .select({ kind: providerCredential.kind })
    .from(providerCredential)
    .where(eq(providerCredential.id, credentialId))
    .limit(1);
  if (!row) throw new Error(`provider_credential ${credentialId} not found`);
  return row.kind;
}

/**
 * Bulk set-based copy of A's chunk rows to B (verbatim text + locators), one
 * statement per owner type. Only ready owners in this collection.
 */
async function copyChunkRows(
  collectionId: string,
  fromModelId: string,
  toModelId: string,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO chunk (source_document_id, embedding_model_id, chunk_no, text, page_range, section)
    SELECT c.source_document_id, ${toModelId}::uuid, c.chunk_no, c.text, c.page_range, c.section
    FROM chunk c
    JOIN source_document sd ON sd.id = c.source_document_id
    WHERE c.embedding_model_id = ${fromModelId}::uuid
      AND sd.collection_id = ${collectionId}::uuid
      AND sd.status = 'ready'
    ON CONFLICT (source_document_id, embedding_model_id, chunk_no) DO NOTHING
  `);

  await db.execute(sql`
    INSERT INTO chunk (uploaded_file_id, embedding_model_id, chunk_no, text, page_range, section)
    SELECT c.uploaded_file_id, ${toModelId}::uuid, c.chunk_no, c.text, c.page_range, c.section
    FROM chunk c
    JOIN uploaded_file uf ON uf.id = c.uploaded_file_id
    WHERE c.embedding_model_id = ${fromModelId}::uuid
      AND uf.collection_id = ${collectionId}::uuid
      AND uf.status = 'ready'
      AND uf.tabular_metadata IS NULL
    ON CONFLICT (uploaded_file_id, embedding_model_id, chunk_no) DO NOTHING
  `);
}

/**
 * Re-split stored text under B's chunking params (used only when B's chunkSize
 * is smaller than A's). Source documents keep their `# <title>` header so dense
 * recall stays anchored; files are split flat from `extracted_markdown`, losing
 * page/section locators. Re-runs replace B's chunks for each document.
 */
const RESPLIT_BATCH = 50;

async function resplitChunkRows(collectionId: string, toModel: EmbeddingModelRow): Promise<void> {
  const opts = { chunkSize: toModel.chunkSize, chunkOverlap: toModel.chunkOverlap };

  // Keyset-paginate both owner types so a large collection's full text never
  // sits in memory at once (the old SELECT pulled every raw_text up front),
  // and overlap each batch's chunk writes with the NEXT batch's fetch + split
  // — splitting is CPU-bound JS, the writes are DB I/O, so the two phases
  // pipeline cleanly. `pendingWrites` is awaited before the next write phase
  // starts (and at the end), so failures still propagate; the detached
  // `.catch` only suppresses a spurious unhandledRejection during the overlap
  // window.
  let pendingWrites: Promise<void> | null = null;
  const flushAfter = (writes: Promise<void>): void => {
    writes.catch(() => {});
    pendingWrites = writes;
  };

  let lastDocId = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const docs = await db
      .select({
        id: sourceDocument.id,
        title: sourceDocument.title,
        uri: sourceDocument.uri,
        // Chunks for the target model derive from the masked variant, like
        // every index artifact (docs/personal-data.md).
        rawText: indexedTextSql(),
      })
      .from(sourceDocument)
      .where(
        and(
          eq(sourceDocument.collectionId, collectionId),
          eq(sourceDocument.status, "ready"),
          gt(sourceDocument.id, sql`${lastDocId}::uuid`),
        ),
      )
      .orderBy(sourceDocument.id)
      .limit(RESPLIT_BATCH);
    if (docs.length === 0) break;
    lastDocId = docs[docs.length - 1]!.id;

    const split: { id: string; pieces: string[] }[] = [];
    for (const doc of docs) {
      const header = `# ${chunkHeaderLabel(doc.title, doc.uri ?? "")}\n\n`;
      split.push({
        id: doc.id,
        pieces: (await splitText(doc.rawText, opts)).map((p) => header + p),
      });
    }

    if (pendingWrites) await pendingWrites;
    flushAfter(
      (async () => {
        for (const s of split) {
          await replaceChunksForOwner({ sourceDocumentId: s.id }, toModel.id, s.pieces);
        }
      })(),
    );
  }

  let lastFileId = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const files = await db
      .select({ id: uploadedFile.id, markdown: uploadedFile.extractedMarkdown })
      .from(uploadedFile)
      .where(
        and(
          eq(uploadedFile.collectionId, collectionId),
          eq(uploadedFile.status, "ready"),
          gt(uploadedFile.id, sql`${lastFileId}::uuid`),
        ),
      )
      .orderBy(uploadedFile.id)
      .limit(RESPLIT_BATCH);
    if (files.length === 0) break;
    lastFileId = files[files.length - 1]!.id;

    const split: { id: string; pieces: string[] }[] = [];
    for (const file of files) {
      if (!file.markdown) continue; // tabular / no extractable text
      split.push({ id: file.id, pieces: await splitText(file.markdown, opts) });
    }

    if (pendingWrites) await pendingWrites;
    flushAfter(
      (async () => {
        for (const s of split) {
          await replaceChunksForOwner({ uploadedFileId: s.id }, toModel.id, s.pieces);
        }
      })(),
    );
  }

  if (pendingWrites) await pendingWrites;
}

async function replaceChunksForOwner(
  owner: { sourceDocumentId: string } | { uploadedFileId: string },
  embeddingModelId: string,
  texts: string[],
): Promise<void> {
  await db.transaction(async (tx) => {
    if ("sourceDocumentId" in owner) {
      await tx
        .delete(chunk)
        .where(
          and(
            eq(chunk.sourceDocumentId, owner.sourceDocumentId),
            eq(chunk.embeddingModelId, embeddingModelId),
          ),
        );
    } else {
      await tx
        .delete(chunk)
        .where(
          and(
            eq(chunk.uploadedFileId, owner.uploadedFileId),
            eq(chunk.embeddingModelId, embeddingModelId),
          ),
        );
    }
    if (texts.length === 0) return;
    await tx.insert(chunk).values(
      texts.map((text, idx) => ({
        ...("sourceDocumentId" in owner
          ? { sourceDocumentId: owner.sourceDocumentId }
          : { uploadedFileId: owner.uploadedFileId }),
        embeddingModelId,
        chunkNo: idx,
        text,
      })),
    );
  });
}

/**
 * Embed every B chunk text in the collection so the Tier-1 cache is populated
 * for B (reconcile copies from there into B's `ce_*` tables). Keyset-paginated
 * by chunk id to bound memory; `embedAllCached` makes re-embeds free.
 */
async function embedCollectionChunks(
  collectionId: string,
  toModel: EmbeddingModelRow,
  embedder: EmbeddingModelV3,
  providerKind: ProviderKind,
  deps: MigrateDeps,
): Promise<number> {
  let lastId = "00000000-0000-0000-0000-000000000000";
  let total = 0;
  let inputTokens = 0;
  let latencyMs = 0;
  for (;;) {
    const rows = await db
      .select({ id: chunk.id, text: chunk.text })
      .from(chunk)
      .leftJoin(sourceDocument, eq(sourceDocument.id, chunk.sourceDocumentId))
      .leftJoin(uploadedFile, eq(uploadedFile.id, chunk.uploadedFileId))
      .where(
        and(
          eq(chunk.embeddingModelId, toModel.id),
          gt(chunk.id, sql`${lastId}::uuid`),
          or(
            eq(sourceDocument.collectionId, collectionId),
            eq(uploadedFile.collectionId, collectionId),
          ),
        ),
      )
      .orderBy(chunk.id)
      .limit(EMBED_BATCH);

    if (rows.length === 0) break;
    lastId = rows[rows.length - 1]!.id;

    const res = await embedAllCached(
      rows.map((r) => r.text),
      embedder,
      { modelKey: toModel.seq, passagePrefix: toModel.passagePrefix },
      "migrate-embed",
      { collectionId },
    );
    inputTokens += res.inputTokens;
    latencyMs += res.latencyMs;
    total += rows.length;
    await deps.onProgress?.(total);
  }

  // Record only the cache-MISS cost — identical strings already embedded under
  // this model (e.g. a second collection on the same target) stay free.
  if (inputTokens > 0) {
    await recordLlmUsage({
      kind: "embed",
      provider: providerKind,
      modelKind: "embedding",
      modelId: toModel.id,
      modelName: toModel.modelName,
      pricing: rowToEmbeddingPricing(toModel),
      tokens: { inputTokens },
      latencyMs,
      attribution: { phase: "migrate-embed", collectionId },
    });
  }
  return total;
}

/**
 * Step 2.5 — enqueue B's reconcile tuples so the worker builds B's `ce_*`
 * tables from the Tier-1 cache we just filled.
 */
export async function enqueueBackfillReconcile(
  collectionId: string,
  toModel: EmbeddingModelRow,
): Promise<void> {
  await enqueueReconcileForModel(collectionId, toModel.seq, toModel.dim);
}

/**
 * Step 3 — B is ready when every B chunk has a Tier-2 row, i.e. the total B
 * chunk count equals the summed row count across B's existing `ce_*` tables.
 * Returns false (keep waiting) while reconcile is still copying or a table is
 * missing.
 */
export async function verifyCollectionReady(
  collectionId: string,
  toModel: EmbeddingModelRow,
): Promise<boolean> {
  const desired = await countCollectionChunks(collectionId, toModel.id);

  let actual = 0;
  for (const type of PAGE_TYPES) {
    const name = derivedTableName({ collectionId, modelKey: toModel.seq, dim: toModel.dim, type });
    if (!(await tableExists(name))) continue;
    const rows = await db.execute(sql`SELECT count(*)::int AS n FROM ${sql.raw(`"${name}"`)}`);
    actual += (rows as unknown as { n: number }[])[0]?.n ?? 0;
  }
  // `actual >= desired` covers the empty-collection case (0 >= 0 → ready) and
  // stays false while reconcile is still copying vectors (actual < desired).
  return actual >= desired;
}

export async function countCollectionChunks(
  collectionId: string,
  embeddingModelId: string,
): Promise<number> {
  const rows = await db.execute(sql`
    SELECT count(*)::int AS n FROM chunk c
    LEFT JOIN source_document sd ON sd.id = c.source_document_id
    LEFT JOIN uploaded_file uf ON uf.id = c.uploaded_file_id
    WHERE c.embedding_model_id = ${embeddingModelId}::uuid
      AND (sd.collection_id = ${collectionId}::uuid OR uf.collection_id = ${collectionId}::uuid)
  `);
  return (rows as unknown as { n: number }[])[0]?.n ?? 0;
}

/**
 * Step 4 — atomic cutover. Order matters for the one-active-per-collection
 * partial unique index: demote A to `retained` BEFORE promoting B to `active`.
 */
export async function cutoverCollection(
  collectionId: string,
  fromModelId: string,
  toModelId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(collectionEmbeddingModel)
      .set({ role: "retained" })
      .where(
        and(
          eq(collectionEmbeddingModel.collectionId, collectionId),
          eq(collectionEmbeddingModel.embeddingModelId, fromModelId),
        ),
      );
    await tx
      .update(collectionEmbeddingModel)
      .set({ role: "active" })
      .where(
        and(
          eq(collectionEmbeddingModel.collectionId, collectionId),
          eq(collectionEmbeddingModel.embeddingModelId, toModelId),
        ),
      );
    await tx
      .update(collection)
      .set({ embeddingModelId: toModelId })
      .where(eq(collection.id, collectionId));
    await tx
      .update(sourceDocument)
      .set({ embeddingModelId: toModelId })
      .where(
        and(
          eq(sourceDocument.collectionId, collectionId),
          eq(sourceDocument.embeddingModelId, fromModelId),
        ),
      );
    await tx
      .update(uploadedFile)
      .set({ embeddingModelId: toModelId })
      .where(
        and(
          eq(uploadedFile.collectionId, collectionId),
          eq(uploadedFile.embeddingModelId, fromModelId),
        ),
      );
  });
}

/**
 * Reverse a cutover while A is still retained. B goes back to `building` (its
 * tables stay, so a re-cutover is instant); A becomes `active` again.
 */
export async function rollbackCollection(
  collectionId: string,
  fromModelId: string,
  toModelId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(collectionEmbeddingModel)
      .set({ role: "building" })
      .where(
        and(
          eq(collectionEmbeddingModel.collectionId, collectionId),
          eq(collectionEmbeddingModel.embeddingModelId, toModelId),
        ),
      );
    await tx
      .update(collectionEmbeddingModel)
      .set({ role: "active" })
      .where(
        and(
          eq(collectionEmbeddingModel.collectionId, collectionId),
          eq(collectionEmbeddingModel.embeddingModelId, fromModelId),
        ),
      );
    await tx
      .update(collection)
      .set({ embeddingModelId: fromModelId })
      .where(eq(collection.id, collectionId));
    await tx
      .update(sourceDocument)
      .set({ embeddingModelId: fromModelId })
      .where(
        and(
          eq(sourceDocument.collectionId, collectionId),
          eq(sourceDocument.embeddingModelId, toModelId),
        ),
      );
    await tx
      .update(uploadedFile)
      .set({ embeddingModelId: fromModelId })
      .where(
        and(
          eq(uploadedFile.collectionId, collectionId),
          eq(uploadedFile.embeddingModelId, toModelId),
        ),
      );
  });
}

/**
 * Step 5 — drop a retained model's footprint for this collection: its `ce_*`
 * tables, its chunk rows, and its membership row. After cleanup across all the
 * model's collections, `getEmbeddingModelUsage` returns zero and the model is
 * deletable. Tier-1 cache rows for the model are left as harmless compute-once
 * cache.
 */
export async function cleanupRetainedModel(
  collectionId: string,
  retainedModel: EmbeddingModelRow,
): Promise<void> {
  for (const type of PAGE_TYPES) {
    await dropDerivedTable({
      collectionId,
      modelKey: retainedModel.seq,
      dim: retainedModel.dim,
      type,
    });
  }
  await db.execute(sql`
    DELETE FROM chunk c
    USING (
      SELECT id FROM source_document WHERE collection_id = ${collectionId}::uuid
      UNION ALL
      SELECT id FROM uploaded_file WHERE collection_id = ${collectionId}::uuid
    ) owners
    WHERE c.embedding_model_id = ${retainedModel.id}::uuid
      AND (c.source_document_id = owners.id OR c.uploaded_file_id = owners.id)
  `);
  await db
    .delete(collectionEmbeddingModel)
    .where(
      and(
        eq(collectionEmbeddingModel.collectionId, collectionId),
        eq(collectionEmbeddingModel.embeddingModelId, retainedModel.id),
      ),
    );
}

/** Collections currently pinned (active) to a model — the migration work-list. */
export async function collectionsPinnedToModel(modelId: string): Promise<string[]> {
  const rows = await db
    .select({ id: collection.id })
    .from(collection)
    .where(eq(collection.embeddingModelId, modelId));
  return rows.map((r) => r.id);
}

export type PageTypeName = PageType;
