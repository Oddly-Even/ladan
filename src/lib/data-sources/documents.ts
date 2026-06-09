import { createHash } from "node:crypto";
import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, dataSource, sourceDocument } from "@/lib/db/schema";
import { ensurePushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { computeEffectiveDate } from "@/lib/mcp/page-dates";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import { enqueuePushDrain } from "@/lib/queue/file-ingest-queue";

export type UpsertSourceDocumentInput = {
  externalId: string;
  title?: string | null;
  uri?: string | null;
  mimeType?: string;
  text?: string;
  markdown?: string;
  json?: unknown;
  metadata?: Record<string, unknown>;
};

export type SourceDocumentStatus = "pending" | "indexing" | "ready" | "failed";

/**
 * Outcome of the cheap raw upsert. `accepted` means the row was inserted or
 * its content changed (now `pending`, a drain job should be enqueued);
 * `unchanged` means the content hash matched an existing row, so nothing was
 * written and no work is needed.
 */
export type UpsertRawOutcome = {
  kind: "accepted" | "unchanged";
  id: string;
  collectionId: string;
  externalId: string;
  status: SourceDocumentStatus;
};

export function contentFromInput(input: UpsertSourceDocumentInput): {
  text: string;
  mimeType: string;
} {
  if (input.markdown !== undefined) {
    return { text: input.markdown, mimeType: input.mimeType ?? "text/markdown" };
  }
  if (input.text !== undefined) {
    return { text: input.text, mimeType: input.mimeType ?? "text/plain" };
  }
  return {
    text: JSON.stringify(input.json, null, 2),
    mimeType: input.mimeType ?? "application/json",
  };
}

function contentHash(input: {
  externalId: string;
  title: string | null;
  uri: string | null;
  mimeType: string;
  text: string;
  metadata?: Record<string, unknown>;
}): Buffer {
  return createHash("sha256")
    .update(input.externalId)
    .update("\0")
    .update(input.title ?? "")
    .update("\0")
    .update(input.uri ?? "")
    .update("\0")
    .update(input.mimeType)
    .update("\0")
    .update(input.text)
    .update("\0")
    .update(JSON.stringify(input.metadata ?? {}))
    .digest();
}

type PushCtx = { collectionId: string; embeddingModelId: string; paused: boolean };

/**
 * Resolve the collection + embedding model for a push data source. Cheap (one
 * indexed join, no provider/model-config columns). Throws if the source isn't
 * a `push` source. Callers handling a bulk batch resolve this once and reuse
 * it across every item rather than per-document. `paused` lets the routes
 * reject ingestion (409) without a second query.
 */
export async function resolvePushCtx(dataSourceId: string): Promise<PushCtx> {
  const [ctx] = await db
    .select({
      collectionId: collection.id,
      embeddingModelId: collection.embeddingModelId,
      paused: dataSource.paused,
    })
    .from(dataSource)
    .innerJoin(collection, eq(collection.id, dataSource.collectionId))
    .where(and(eq(dataSource.id, dataSourceId), eq(dataSource.kind, "push")))
    .limit(1);
  if (!ctx) throw new Error(`push data_source ${dataSourceId} not found`);
  return ctx;
}

/**
 * Cheap, bounded write path for a single pushed document — NO provider call.
 * Validates, computes the content hash, and upserts the raw `source_document`
 * row as `pending`. A content-hash short-circuit (`setWhere`) makes an
 * unchanged re-push a true no-op: the update is suppressed, so a re-sync of a
 * mostly-unchanged CMS does no chunk/embed work at all. The actual
 * chunking + embedding happens later in the push drain job.
 *
 * Does NOT enqueue the drain job — the caller does, so a bulk batch enqueues
 * once for the whole request. Pass a pre-resolved `ctx` to skip the per-item
 * join when looping a batch.
 */
export async function upsertPushDocumentRaw(
  dataSourceId: string,
  input: UpsertSourceDocumentInput,
  ctx?: PushCtx,
): Promise<UpsertRawOutcome> {
  const resolvedCtx = ctx ?? (await resolvePushCtx(dataSourceId));

  const resolved = contentFromInput(input);
  const rawText = resolved.text.trim();
  if (!rawText) throw new Error("document text is empty");

  const title = input.title ?? null;
  const uri = input.uri ?? null;
  const hash = contentHash({
    externalId: input.externalId,
    title,
    uri,
    mimeType: resolved.mimeType,
    text: rawText,
    metadata: input.metadata,
  });

  // Push payloads may carry article / Dublin Core dates in `metadata`; fall
  // back to the write time when they don't (push has no fetch signal).
  const now = new Date();
  const effectiveDate = computeEffectiveDate(input.metadata ?? null, { updatedAt: now });

  const [row] = await db
    .insert(sourceDocument)
    .values({
      dataSourceId,
      collectionId: resolvedCtx.collectionId,
      kind: "push",
      externalId: input.externalId,
      title,
      uri,
      mimeType: resolved.mimeType,
      rawText,
      metadata: input.metadata ?? null,
      contentHash: hash,
      status: "pending",
      error: null,
      embeddingModelId: resolvedCtx.embeddingModelId,
      updatedAt: now,
      indexedAt: null,
      effectiveDate,
    })
    .onConflictDoUpdate({
      target: [sourceDocument.dataSourceId, sourceDocument.externalId],
      set: {
        title,
        uri,
        mimeType: resolved.mimeType,
        rawText,
        metadata: input.metadata ?? null,
        contentHash: hash,
        status: "pending",
        error: null,
        embeddingModelId: resolvedCtx.embeddingModelId,
        updatedAt: now,
        indexedAt: null,
        effectiveDate,
      },
      // Dedup short-circuit: only (re)write when the content actually changed.
      // An identical re-push leaves the row — and its `ready` status — untouched.
      setWhere: sql`${sourceDocument.contentHash} IS DISTINCT FROM ${hash}`,
    })
    .returning({ id: sourceDocument.id });

  if (row) {
    return {
      kind: "accepted",
      id: row.id,
      collectionId: resolvedCtx.collectionId,
      externalId: input.externalId,
      status: "pending",
    };
  }

  // setWhere suppressed the update → content unchanged. Fetch the existing id
  // + status so the caller can report it.
  const [existing] = await db
    .select({ id: sourceDocument.id, status: sourceDocument.status })
    .from(sourceDocument)
    .where(
      and(
        eq(sourceDocument.dataSourceId, dataSourceId),
        eq(sourceDocument.externalId, input.externalId),
      ),
    )
    .limit(1);
  if (!existing) throw new Error("source_document upsert returned no row");
  return {
    kind: "unchanged",
    id: existing.id,
    collectionId: resolvedCtx.collectionId,
    externalId: input.externalId,
    status: existing.status,
  };
}

/** Stable push source captures funnel into, per collection. */
const CAPTURE_SOURCE_SLUG = "captured-documents";
const CAPTURE_SOURCE_NAME = "Captured documents";

/**
 * Save a document's text into a collection in one call: ensure the collection's
 * dedicated "captured documents" push source, then upsert the document and
 * enqueue the drain job. The external id is content-addressed (sha256 of
 * title ‖ text) so re-capturing the same document is idempotent rather than
 * producing duplicates. This is the file-drop→ingest path for hosts that only
 * surface a file's extracted text to the model (e.g. Eneo) — the model passes
 * the text it can see. Like every push write it is async: the text becomes
 * searchable once the drain job runs, not synchronously.
 */
export async function captureDocumentToCollection(
  collectionSlug: string,
  input: { title: string; text: string },
): Promise<UpsertRawOutcome> {
  const source = await ensurePushDataSourceForCollection(collectionSlug, {
    name: CAPTURE_SOURCE_NAME,
    slug: CAPTURE_SOURCE_SLUG,
  });
  const externalId = createHash("sha256")
    .update(input.title)
    .update("\0")
    .update(input.text)
    .digest("hex");
  const outcome = await upsertPushDocumentRaw(source.id, {
    externalId,
    title: input.title,
    text: input.text,
  });
  if (outcome.kind === "accepted") await enqueuePushDrain(source.id);
  return outcome;
}

export type PushSourceProgress = {
  dataSourceId: string;
  counts: { pending: number; indexing: number; ready: number; failed: number };
};

/** Per-status document counts for a push source — backs the status endpoint. */
export async function pushSourceProgress(dataSourceId: string): Promise<PushSourceProgress> {
  const rows = await db
    .select({ status: sourceDocument.status, count: sql<number>`count(*)::int` })
    .from(sourceDocument)
    .where(eq(sourceDocument.dataSourceId, dataSourceId))
    .groupBy(sourceDocument.status);

  const counts = { pending: 0, indexing: 0, ready: 0, failed: 0 };
  for (const r of rows) counts[r.status] = r.count;
  return { dataSourceId, counts };
}

/**
 * Count of `pending` documents across all push sources — the backpressure
 * signal for the bulk endpoint (429 when it exceeds `PUSH_MAX_QUEUE_DEPTH`).
 * Measures real outstanding work, not BullMQ queue depth: the drain queue is
 * shared with file-ingest and coalesced per source, so its depth is
 * ~O(active sources), not O(pending docs).
 */
export async function pendingPushDocCount(): Promise<number> {
  const [{ total } = { total: 0 }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(sourceDocument)
    .where(eq(sourceDocument.status, "pending"));
  return total;
}

export type PushDocumentRow = {
  id: string;
  externalId: string;
  title: string | null;
  uri: string | null;
  mimeType: string;
  status: SourceDocumentStatus;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
  indexedAt: Date | null;
};

export type ListPushDocumentsOptions = {
  status?: SourceDocumentStatus;
  /** Case-insensitive substring match against externalId + title. */
  search?: string;
  limit?: number;
  offset?: number;
};

/**
 * Paginated, filterable list of a push source's documents — backs the operator
 * document panel. Ordered newest-changed first. Returns the page plus the total
 * matching count so the UI can paginate.
 */
export async function listPushDocuments(
  dataSourceId: string,
  opts: ListPushDocumentsOptions = {},
): Promise<{ items: PushDocumentRow[]; total: number }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);

  const filters = [eq(sourceDocument.dataSourceId, dataSourceId)];
  if (opts.status) filters.push(eq(sourceDocument.status, opts.status));
  const search = opts.search?.trim();
  if (search) {
    const like = `%${search}%`;
    const match = or(ilike(sourceDocument.externalId, like), ilike(sourceDocument.title, like));
    if (match) filters.push(match);
  }
  const where = and(...filters);

  const items = await db
    .select({
      id: sourceDocument.id,
      externalId: sourceDocument.externalId,
      title: sourceDocument.title,
      uri: sourceDocument.uri,
      mimeType: sourceDocument.mimeType,
      status: sourceDocument.status,
      error: sourceDocument.error,
      createdAt: sourceDocument.createdAt,
      updatedAt: sourceDocument.updatedAt,
      indexedAt: sourceDocument.indexedAt,
    })
    .from(sourceDocument)
    .where(where)
    .orderBy(desc(sourceDocument.updatedAt))
    .limit(limit)
    .offset(offset);

  const [{ total } = { total: 0 }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(sourceDocument)
    .where(where);

  return { items, total };
}

/**
 * Requeue every `failed` document in a push source: flip it back to `pending`,
 * clear the error, and kick the drain job. Returns how many were requeued.
 */
export async function retryFailedPushDocuments(
  dataSourceId: string,
): Promise<{ requeued: number }> {
  const requeued = await db
    .update(sourceDocument)
    .set({ status: "pending", error: null, updatedAt: new Date() })
    .where(and(eq(sourceDocument.dataSourceId, dataSourceId), eq(sourceDocument.status, "failed")))
    .returning({ id: sourceDocument.id });
  if (requeued.length > 0) await enqueuePushDrain(dataSourceId);
  return { requeued: requeued.length };
}

/**
 * Ready/failed document counts grouped by data source — one query for a set of
 * push sources (e.g. a collection's cards), avoiding an N+1.
 */
export async function pushDocCountsForDataSources(
  ids: string[],
): Promise<Record<string, { ready: number; failed: number }>> {
  if (ids.length === 0) return {};
  const rows = await db
    .select({
      dataSourceId: sourceDocument.dataSourceId,
      ready: sql<number>`count(*) filter (where ${sourceDocument.status} = 'ready')::int`,
      failed: sql<number>`count(*) filter (where ${sourceDocument.status} = 'failed')::int`,
    })
    .from(sourceDocument)
    .where(inArray(sourceDocument.dataSourceId, ids))
    .groupBy(sourceDocument.dataSourceId);
  const out: Record<string, { ready: number; failed: number }> = {};
  for (const r of rows) out[r.dataSourceId] = { ready: r.ready, failed: r.failed };
  return out;
}

export type DeletePushDocumentResult = { kind: "deleted" } | { kind: "not-found" };

export async function deletePushDocument(
  dataSourceId: string,
  externalId: string,
): Promise<DeletePushDocumentResult> {
  const deleted = await db
    .delete(sourceDocument)
    .where(
      and(eq(sourceDocument.dataSourceId, dataSourceId), eq(sourceDocument.externalId, externalId)),
    )
    .returning({ collectionId: sourceDocument.collectionId });
  const row = deleted[0];
  if (!row) return { kind: "not-found" };
  await enqueueReconcileForCollections([row.collectionId]);
  return { kind: "deleted" };
}
