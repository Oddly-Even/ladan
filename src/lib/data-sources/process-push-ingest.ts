/**
 * Async push-ingest orchestration. Lives outside the BullMQ worker file so the
 * same code path is exercised from integration tests without booting the queue
 * (mirrors `src/lib/files/process-file-ingest.ts`).
 *
 * The push HTTP request only writes a raw `source_document` (status `pending`)
 * and enqueues; this is where the expensive work happens — claim a batch of
 * pending docs, chunk them, embed the COMBINED chunk set across documents (so
 * each provider call is filled near its array/token ceiling instead of one
 * tiny call per document), write chunks, flip to `ready`, and enqueue a single
 * coalesced reconcile per collection.
 */
import { and, eq, sql } from "drizzle-orm";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import { db } from "@/lib/db/client";
import {
  chunk,
  collection,
  dataSource,
  embeddingModel,
  providerCredential,
  sourceDocument,
} from "@/lib/db/schema";
import { loadConfig } from "@/lib/config";
import { splitText } from "@/lib/indexer/chunking";
import { embedAllCached } from "@/lib/indexer/embed-cached";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import { enqueuePushDrain } from "@/lib/queue/file-ingest-queue";
import { embeddingModelForCredential } from "@/lib/providers/ai-sdk-factory";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { rowToEmbeddingPricing } from "@/lib/usage/pricing";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import { logger } from "@/lib/logger";

export type ProcessPushIngestDeps = {
  embeddingModelFactory?: (credentialId: string, modelName: string) => Promise<EmbeddingModelV3>;
  batchSize?: number;
  maxDocsPerRun?: number;
};

export type ProcessPushIngestResult = {
  claimed: number;
  ready: number;
  failed: number;
  /** True when the claim was full, so a follow-up drain job was enqueued. */
  hasMore: boolean;
};

type ClaimedRow = {
  id: string;
  external_id: string;
  title: string | null;
  raw_text: string;
};

async function defaultEmbedderFactory(
  credentialId: string,
  modelName: string,
): Promise<EmbeddingModelV3> {
  const cred = await loadProviderCredential(credentialId);
  if (!cred) throw new Error(`provider_credential ${credentialId} not found`);
  return embeddingModelForCredential(cred, modelName);
}

/** Slice a flat array into fixed-size batches. */
function batchInto<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Drain pending push documents for one data source. Returns the work done; the
 * worker logs it. Designed to be safely re-run: the claim flips rows to
 * `indexing` under `FOR UPDATE SKIP LOCKED`, so concurrent invocations (or
 * worker replicas) never double-process the same document.
 */
export async function processPushIngest(
  dataSourceId: string,
  deps: ProcessPushIngestDeps = {},
): Promise<ProcessPushIngestResult> {
  const cfg = loadConfig();
  const batchSize = deps.batchSize ?? cfg.PUSH_EMBED_BATCH_SIZE;
  const maxDocsPerRun = deps.maxDocsPerRun ?? cfg.PUSH_MAX_DOCS_PER_RUN;

  const [ctx] = await db
    .select({
      collectionId: collection.id,
      paused: dataSource.paused,
      model: embeddingModel,
      providerKind: providerCredential.kind,
    })
    .from(dataSource)
    .innerJoin(collection, eq(collection.id, dataSource.collectionId))
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .innerJoin(providerCredential, eq(providerCredential.id, embeddingModel.providerCredentialId))
    .where(eq(dataSource.id, dataSourceId))
    .limit(1);
  if (!ctx) throw new Error(`push data_source ${dataSourceId} not found`);

  // Paused → leave queued docs untouched; they drain after a resume.
  if (ctx.paused) return { claimed: 0, ready: 0, failed: 0, hasMore: false };

  const model = ctx.model;
  const collectionId = ctx.collectionId;

  // Claim a bounded batch. The `indexing` flip + SKIP LOCKED is the
  // concurrency guard: another slot/replica claiming the same source skips
  // these rows.
  const claimed = (await db.execute(sql`
    UPDATE source_document
    SET status = 'indexing', updated_at = now()
    WHERE id IN (
      SELECT id FROM source_document
      WHERE data_source_id = ${dataSourceId}::uuid AND status = 'pending'
      ORDER BY created_at
      LIMIT ${maxDocsPerRun}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, external_id, title,
      -- Chunks derive from the masked variant (see indexedTextSql / docs/personal-data.md).
      COALESCE(masked_text, raw_text) AS raw_text
  `)) as unknown as ClaimedRow[];

  if (claimed.length === 0) {
    return { claimed: 0, ready: 0, failed: 0, hasMore: false };
  }

  // Chunk every claimed doc, building a flat chunk array (with per-doc offsets)
  // so the combined set can be embedded in provider-saturating batches.
  type DocChunks = { id: string; chunks: string[] };
  const perDoc: DocChunks[] = [];
  const flat: string[] = [];
  for (const row of claimed) {
    const header = `# ${row.title ?? row.external_id}\n\n`;
    const chunks = (
      await splitText(row.raw_text, {
        chunkSize: model.chunkSize,
        chunkOverlap: model.chunkOverlap,
      })
    ).map((c) => header + c);
    perDoc.push({ id: row.id, chunks });
    flat.push(...chunks);
  }

  // Embed the combined set in batches — this is the cross-document saturation.
  // `embedAllCached` only calls the provider for cache misses and its sole
  // side effect is populating Tier-1, which reconcile reads from; we discard
  // the returned vectors.
  const embedder = deps.embeddingModelFactory
    ? await deps.embeddingModelFactory(model.providerCredentialId, model.modelName)
    : await defaultEmbedderFactory(model.providerCredentialId, model.modelName);

  await withLlmSpan("push-ingest-embed", async () => {
    for (const slice of batchInto(flat, batchSize)) {
      if (slice.length === 0) continue;
      const result = await embedAllCached(
        slice,
        embedder,
        { modelKey: model.seq, passagePrefix: model.passagePrefix },
        "push-ingest-embed",
        { collectionId },
      );
      await recordLlmUsage({
        kind: "embed",
        provider: ctx.providerKind,
        modelKind: "embedding",
        modelId: model.id,
        modelName: model.modelName,
        pricing: rowToEmbeddingPricing(model),
        tokens: { inputTokens: result.inputTokens },
        latencyMs: result.latencyMs,
        attribution: { phase: "push-ingest-embed", collectionId },
      });
    }
  });

  // Persist per document: one transaction each so a single bad doc fails alone
  // and `ready` flips stay independent. Chunk-write + ready-flip happen
  // together, so reconcile (which filters `status='ready'`) never sees a
  // half-written doc.
  let ready = 0;
  let failed = 0;
  for (const doc of perDoc) {
    try {
      if (doc.chunks.length === 0) throw new Error("document produced no chunks");
      await db.transaction(async (tx) => {
        await tx.delete(chunk).where(eq(chunk.sourceDocumentId, doc.id));
        await tx.insert(chunk).values(
          doc.chunks.map((text, idx) => ({
            sourceDocumentId: doc.id,
            embeddingModelId: model.id,
            chunkNo: idx,
            text,
          })),
        );
        await tx
          .update(sourceDocument)
          .set({ status: "ready", error: null, indexedAt: new Date(), updatedAt: new Date() })
          .where(eq(sourceDocument.id, doc.id));
      });
      ready++;
    } catch (err) {
      failed++;
      const message = err instanceof Error ? err.message : String(err);
      await db
        .update(sourceDocument)
        .set({ status: "failed", error: message, updatedAt: new Date() })
        .where(eq(sourceDocument.id, doc.id));
      logger.error({ sourceDocumentId: doc.id, err: message }, "push-ingest doc failed");
    }
  }

  // One coalesced reconcile for the whole batch (the reconcile queue absorbs
  // the burst across batches via its own jobId + delay).
  await enqueueReconcileForCollections([collectionId]);

  // Full claim → backlog likely remains; re-enqueue to drain in bounded jobs.
  const hasMore = claimed.length >= maxDocsPerRun;
  if (hasMore) await enqueuePushDrain(dataSourceId);

  return { claimed: claimed.length, ready, failed, hasMore };
}

/**
 * Sweep: re-enqueue a drain job for every push source that still has `pending`
 * documents. Safety net for the window where a push lands while a source's
 * drain job is active (its coalescing jobId rejects the duplicate enqueue).
 */
export async function sweepPendingPushSources(): Promise<{ sources: number }> {
  const rows = await db
    .selectDistinct({ dataSourceId: sourceDocument.dataSourceId })
    .from(sourceDocument)
    .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
    .where(and(eq(sourceDocument.status, "pending"), eq(dataSource.paused, false)));
  for (const r of rows) await enqueuePushDrain(r.dataSourceId);
  return { sources: rows.length };
}
