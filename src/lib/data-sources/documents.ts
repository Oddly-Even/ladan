import { createHash } from "node:crypto";
import { and, desc, eq, ilike, inArray, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { inheritedAuthorityTier } from "@/lib/authority/sql";
import { inheritedSensitivity } from "@/lib/confidentiality/sql";
import { AUTHORITY_TIERS, type AuthorityTier } from "@/lib/authority/tiers";
import type { SensitivityLevel } from "@/lib/confidentiality/levels";
import {
  collection,
  dataSource,
  sourceDocument,
  sourceDocumentRelation,
  uploadedFile,
} from "@/lib/db/schema";
import { resolvePageDates, toIsoDate, type PageDates } from "@oddly-even/kravla";
import { validateConceptId } from "@/lib/curated/concept-id";
import type { CuratedDocUpsert } from "@/lib/schemas/data-source";
import { ensurePushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import { enqueuePushDrain } from "@/lib/queue/file-ingest-queue";
import { partitionApprovedTagKeys, replaceDocumentTags } from "@/lib/document-tags";
import { vocabularyKey } from "@/lib/tag-vocabulary";
import { maskConfigKey, maskedTextOrNull, piiColumns } from "@/lib/pii/scan";
import { getPiiSafeSet } from "@/lib/pii/safe-list";
import { piiFlaggedSql, type PiiFilter } from "@/lib/pii/list";
import type { PiiCounts } from "@/lib/pii/kinds";

export type UpsertSourceDocumentInput = {
  externalId: string;
  title?: string | null;
  uri?: string | null;
  /**
   * Ancestor folder chain (breadcrumb), root-first, excluding the document's
   * own title. `null`/`[]` = root. Not the document URL — that's `uri`.
   */
  path?: string[] | null;
  mimeType?: string;
  text?: string;
  markdown?: string;
  json?: unknown;
  metadata?: Record<string, unknown>;
  /**
   * Controlled-vocabulary tag keys for the document (`source_document_tag`,
   * kind `system` — pipeline-owned, replaced wholesale on every write that
   * carries the field; operator-applied `user` tags are untouched). Unapproved
   * keys are soft-dropped and echoed back via `ignoredTags`. Deliberately NOT
   * part of `content_hash`: a tag-only re-push hits the `unchanged` branch and
   * the tags are still applied — retagging never re-embeds.
   */
  tags?: string[];
};

/**
 * ASCII unit separator. Joins folder path segments into the `path_text` query
 * key. Unreachable in a real folder name, so it never collides. MUST stay in
 * sync with the `source_document.path_text` generated column in schema.ts.
 */
const PATH_SEP = "\x1f";

/** Trim segments and drop empties. `null`/`undefined`/all-empty → `[]` (root). */
export function normalizePath(path?: string[] | null): string[] {
  if (!path) return [];
  return path.map((s) => s.trim()).filter((s) => s.length > 0);
}

/**
 * The sentinel-wrapped, `\x1f`-joined string matching the generated `path_text`
 * column for a normalized path. `[]` → `"\x1f\x1f"` (root). Used to build the
 * row-hash input so a presentational path edit is captured.
 */
export function pathTextOf(path: string[]): string {
  return PATH_SEP + path.join(PATH_SEP) + PATH_SEP;
}

/** Escape LIKE metacharacters so a folder name matches literally (default `\` escape). */
function escapeLike(segment: string): string {
  return segment.replace(/[\\%_]/g, "\\$&");
}

/**
 * `LIKE` pattern selecting a folder subtree — the folder itself AND every
 * descendant — for a non-empty path prefix. e.g. `["Docs","HR"]` →
 * `"\x1fDocs\x1fHR\x1f%"`, which matches `\x1fDocs\x1fHR\x1f` (docs directly in
 * HR, `%` = empty) and `\x1fDocs\x1fHR\x1fBenefits\x1f` (deeper). Left-anchored,
 * so the `text_pattern_ops` index is usable. Caller must skip the filter for an
 * empty prefix (that means "no scope", not "root only").
 */
export function pathPrefixLike(path: string[]): string {
  return PATH_SEP + normalizePath(path).map(escapeLike).join(PATH_SEP) + PATH_SEP + "%";
}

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
  /**
   * True only when the row now needs (re)embedding — i.e. it ended up
   * `pending` because content (text/mimeType) changed or the row is new. A
   * presentational-only change (path/title/uri/metadata) is `accepted` but
   * `needsDrain: false`: the row was rewritten in place and stays `ready`, so
   * the caller must NOT enqueue a drain. An `unchanged` no-op is also `false`.
   */
  needsDrain: boolean;
  /**
   * Requested tag keys that were dropped for not being `approved` vocabulary
   * entries. Only present when the input carried `tags`; `[]` = all applied.
   */
  ignoredTags?: string[];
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

/**
 * Fingerprint over only the inputs that change chunks/embeddings. A re-push
 * whose `index_hash` is unchanged keeps its `ready` status and indexed chunks —
 * no re-embed. (`externalId` is the row key, not content, so it's excluded: it
 * never changes for a given row.)
 */
function indexHash(input: { mimeType: string; text: string }): Buffer {
  return createHash("sha256").update(input.mimeType).update("\0").update(input.text).digest();
}

/**
 * Full-row fingerprint over content AND presentational fields (title, uri,
 * path, metadata). Drives the upsert no-op short-circuit: an identical re-push
 * (everything equal) leaves the row — and its status — untouched.
 */
function rowHash(input: {
  externalId: string;
  title: string | null;
  uri: string | null;
  pathText: string;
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
    .update(input.pathText)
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
 * Push-only public wrapper: resolves the push context (asserting `kind='push'`,
 * which keeps the REST push/sync/file routes push-scoped) then writes the row
 * with kind `push`. See `writeSourceDocumentRow` for the write semantics.
 */
export async function upsertPushDocumentRaw(
  dataSourceId: string,
  input: UpsertSourceDocumentInput,
  ctx?: PushCtx,
): Promise<UpsertRawOutcome> {
  const resolvedCtx = ctx ?? (await resolvePushCtx(dataSourceId));
  return writeSourceDocumentRow(dataSourceId, "push", input, resolvedCtx);
}

type WriteDocKind = "push" | "curated";
/** Minimal context for the row write — a superset is fine (e.g. `PushCtx`). */
type WriteCtx = { collectionId: string; embeddingModelId: string };

/**
 * Cheap, bounded write path for a single pushed document — NO provider call.
 * Validates, computes the two fingerprints, and upserts the raw
 * `source_document` row. Two short-circuits keep re-syncs cheap:
 *
 * - `setWhere` on the row hash: an identical re-push (everything equal) is a
 *   true no-op — the update is suppressed, the row and its status are untouched.
 * - status `CASE` on the index hash: a re-push that changed only presentational
 *   fields (path/title/uri/metadata) rewrites the row in place but KEEPS its
 *   `ready` status and chunks — no re-embed. Only a content change (text or
 *   mime type) flips it back to `pending`. Search reads title/uri/path live,
 *   so a folder move/rename is visible immediately with no reconcile.
 *
 * Does NOT enqueue the drain job — the caller does (gated on `needsDrain`), so
 * a bulk batch enqueues once for the whole request. Pass a pre-resolved `ctx`
 * to skip the per-item join when looping a batch.
 */
async function writeSourceDocumentRow(
  dataSourceId: string,
  kind: WriteDocKind,
  input: UpsertSourceDocumentInput,
  resolvedCtx: WriteCtx,
  opts?: { dates?: PageDates; authorityTier?: AuthorityTier; sensitivity?: SensitivityLevel },
): Promise<UpsertRawOutcome> {
  const resolved = contentFromInput(input);
  const rawText = resolved.text.trim();
  // Curated docs may be stubs (frontmatter only, no body) — a valid OKF concept.
  // Other kinds (push) still require content.
  if (!rawText && kind !== "curated") throw new Error("document text is empty");
  // The masking step of the pipeline (docs/personal-data.md): the original is
  // stored as raw_text and hashed below; the drain job chunks from
  // COALESCE(masked_text, raw_text). A masked-variant change flips the row
  // back to `pending` even when the content hash is unchanged.
  const safe = await getPiiSafeSet();
  const maskedText = maskedTextOrNull(rawText, undefined, safe);
  const piiMaskConfig = maskConfigKey();

  const title = input.title ?? null;
  const uri = input.uri ?? null;
  const path = normalizePath(input.path);
  const pathValue = path.length > 0 ? path : null;
  const pathText = pathTextOf(path);
  const iHash = indexHash({ mimeType: resolved.mimeType, text: rawText });
  const rHash = rowHash({
    externalId: input.externalId,
    title,
    uri,
    pathText,
    mimeType: resolved.mimeType,
    text: rawText,
    metadata: input.metadata,
  });

  // Push payloads may carry article / Dublin Core dates in `metadata`; fall
  // back to the write time when they don't (push has no fetch signal).
  const now = new Date();
  const dates = opts?.dates ?? resolvePageDates({ metadata: input.metadata ?? null });
  const publishedAt = dates.publishedAt ? new Date(dates.publishedAt) : null;
  const modifiedAt = dates.modifiedAt ? new Date(dates.modifiedAt) : null;
  const effectiveDate = modifiedAt ?? publishedAt ?? now;
  const pii = piiColumns(rawText, safe);

  // In the conflict path `sourceDocument.indexHash` is the EXISTING row's value
  // (pre-update); a content change reverts to `pending` and clears the
  // index timestamp/error, a presentational-only change preserves them. The
  // masked variant feeds the chunks, so a mask change re-indexes too.
  const contentChanged = sql`(${sourceDocument.indexHash} IS DISTINCT FROM ${iHash} OR ${sourceDocument.maskedText} IS DISTINCT FROM ${maskedText})`;

  const [row] = await db
    .insert(sourceDocument)
    .values({
      dataSourceId,
      collectionId: resolvedCtx.collectionId,
      kind,
      externalId: input.externalId,
      title,
      uri,
      path: pathValue,
      pathText,
      mimeType: resolved.mimeType,
      rawText,
      maskedText,
      piiMaskConfig,
      metadata: input.metadata ?? null,
      contentHash: rHash,
      indexHash: iHash,
      status: "pending",
      error: null,
      embeddingModelId: resolvedCtx.embeddingModelId,
      updatedAt: now,
      indexedAt: null,
      // Freshness watermark for the orphan sweep — bumped on EVERY push (incl.
      // the unchanged no-op branch below), so a full re-sync marks every still-
      // present document as seen and `sweepUnseenPushDocuments` deletes the rest.
      lastSeenAt: now,
      publishedAt,
      modifiedAt,
      dateSources: dates.dateSources,
      effectiveDate,
      // Operator-provided content (curated OKF `integrity`) sets its own
      // per-document tier; bulk push inherits the owning source's tier.
      authorityTier: opts?.authorityTier ?? inheritedAuthorityTier(dataSourceId),
      sensitivity: opts?.sensitivity ?? inheritedSensitivity(dataSourceId),
      ...pii,
    })
    .onConflictDoUpdate({
      target: [sourceDocument.dataSourceId, sourceDocument.externalId],
      set: {
        title,
        uri,
        path: pathValue,
        pathText,
        mimeType: resolved.mimeType,
        rawText,
        maskedText,
        piiMaskConfig,
        metadata: input.metadata ?? null,
        contentHash: rHash,
        indexHash: iHash,
        status: sql`CASE WHEN ${contentChanged} THEN 'pending' ELSE ${sourceDocument.status} END`,
        error: sql`CASE WHEN ${contentChanged} THEN NULL ELSE ${sourceDocument.error} END`,
        embeddingModelId: resolvedCtx.embeddingModelId,
        updatedAt: now,
        indexedAt: sql`CASE WHEN ${contentChanged} THEN NULL ELSE ${sourceDocument.indexedAt} END`,
        lastSeenAt: now,
        publishedAt,
        modifiedAt,
        dateSources: dates.dateSources,
        effectiveDate,
        // Only an explicit per-document tier is rewritten on update; an inherited
        // tier is left untouched so an operator's source-level re-tiering survives.
        ...(opts?.authorityTier ? { authorityTier: opts.authorityTier } : {}),
        ...(opts?.sensitivity ? { sensitivity: opts.sensitivity } : {}),
        ...pii,
      },
      // Dedup short-circuit: only (re)write when SOMETHING changed (content,
      // presentation, or the masked variant). An identical re-push leaves the
      // row untouched (the PII flags are a pure function of the unchanged
      // text, so they stay accurate).
      setWhere: sql`(${sourceDocument.contentHash} IS DISTINCT FROM ${rHash} OR ${sourceDocument.maskedText} IS DISTINCT FROM ${maskedText})`,
    })
    .returning({ id: sourceDocument.id, status: sourceDocument.status });

  if (row) {
    const ignoredTags = await applyDocumentInputTags(row.id, input.tags);
    return {
      kind: "accepted",
      id: row.id,
      collectionId: resolvedCtx.collectionId,
      externalId: input.externalId,
      status: row.status,
      needsDrain: row.status === "pending",
      ...(ignoredTags !== undefined ? { ignoredTags } : {}),
    };
  }

  // setWhere suppressed the update → nothing changed. Still bump the freshness
  // watermark (a no-op re-push during a sync must mark the doc as seen, or the
  // orphan sweep would delete an unchanged document), and fetch the existing id
  // + status so the caller can report it. RETURNING folds both into one query.
  const [existing] = await db
    .update(sourceDocument)
    .set({ lastSeenAt: now })
    .where(
      and(
        eq(sourceDocument.dataSourceId, dataSourceId),
        eq(sourceDocument.externalId, input.externalId),
      ),
    )
    .returning({ id: sourceDocument.id, status: sourceDocument.status });
  if (!existing) throw new Error("source_document upsert returned no row");
  // Tags live OUTSIDE the row hash, so a tag-only re-push lands here — apply
  // them anyway. `unchanged` speaks about the content, not the tag rows.
  const ignoredTags = await applyDocumentInputTags(existing.id, input.tags);
  return {
    kind: "unchanged",
    id: existing.id,
    collectionId: resolvedCtx.collectionId,
    externalId: input.externalId,
    status: existing.status,
    needsDrain: false,
    ...(ignoredTags !== undefined ? { ignoredTags } : {}),
  };
}

/**
 * Materialize a write's `tags` field as the document's `system`-kind tag rows.
 * `undefined` = the write didn't speak about tags — existing rows are left
 * alone. Returns the soft-dropped (unapproved) keys for the caller to echo.
 */
async function applyDocumentInputTags(
  sourceDocumentId: string,
  tags: string[] | undefined,
): Promise<string[] | undefined> {
  if (tags === undefined) return undefined;
  const { approved, ignored } = await partitionApprovedTagKeys(tags);
  await replaceDocumentTags(sourceDocumentId, approved, "system");
  return ignored;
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
  if (outcome.needsDrain) await enqueuePushDrain(source.id);
  return outcome;
}

export type PushSourceProgress = {
  dataSourceId: string;
  counts: { pending: number; indexing: number; ready: number; failed: number };
};

/**
 * Per-status document counts for a push source — backs the status endpoint
 * and the operator status board. Folds in the source's binary documents
 * (`uploaded_file` rows pushed via /documents/file), whose lifecycle maps
 * queued→pending and processing→indexing, so a file-only push run is just
 * as observable as a JSON one.
 */
export async function pushSourceProgress(dataSourceId: string): Promise<PushSourceProgress> {
  const [rows, fileRows] = await Promise.all([
    db
      .select({ status: sourceDocument.status, count: sql<number>`count(*)::int` })
      .from(sourceDocument)
      .where(eq(sourceDocument.dataSourceId, dataSourceId))
      .groupBy(sourceDocument.status),
    db
      .select({ status: uploadedFile.status, count: sql<number>`count(*)::int` })
      .from(uploadedFile)
      .where(eq(uploadedFile.dataSourceId, dataSourceId))
      .groupBy(uploadedFile.status),
  ]);

  const counts = { pending: 0, indexing: 0, ready: 0, failed: 0 };
  for (const r of rows) counts[r.status] += r.count;
  const fileStatusMap = {
    queued: "pending",
    processing: "indexing",
    ready: "ready",
    failed: "failed",
  } as const;
  for (const r of fileRows) counts[fileStatusMap[r.status]] += r.count;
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
  /** Ancestor folder chain (root-first), or `null` for root. */
  path: string[] | null;
  mimeType: string;
  status: SourceDocumentStatus;
  error: string | null;
  /** Personal-data scan result (kinds + counts). `null` = not yet scanned. */
  piiCounts: PiiCounts | null;
  createdAt: Date;
  updatedAt: Date;
  indexedAt: Date | null;
};

export type ListPushDocumentsOptions = {
  status?: SourceDocumentStatus;
  /** Case-insensitive substring match against externalId + title. */
  search?: string;
  /** Only documents whose PII scan found personal data ("any" or one kind). */
  pii?: PiiFilter;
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
): Promise<{ items: PushDocumentRow[]; total: number; limit: number; offset: number }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);

  const filters = [eq(sourceDocument.dataSourceId, dataSourceId)];
  if (opts.status) filters.push(eq(sourceDocument.status, opts.status));
  if (opts.pii) {
    filters.push(piiFlaggedSql(opts.pii === "any" ? undefined : opts.pii));
  }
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
      path: sourceDocument.path,
      mimeType: sourceDocument.mimeType,
      status: sourceDocument.status,
      error: sourceDocument.error,
      piiCounts: sourceDocument.piiCounts,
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

  return { items, total, limit, offset };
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

export type SweepResult = { deleted: number; collectionId: string | null; dryRun: boolean };

/**
 * Orphan sweep: delete every document in a push source NOT seen since `since` —
 * the watermark a client records before a full re-sync. Each push bumps
 * `last_seen_at`, so after the client re-pushes everything it still has, the
 * leftovers (deleted upstream, never re-pushed) are exactly the rows with
 * `last_seen_at < since` (or NULL, for rows predating the watermark column).
 * Deleting them cascades their chunks; one coalesced reconcile then clears the
 * derived search rows, mirroring `deletePushDocument`.
 *
 * `since` is REQUIRED and explicit — there is deliberately no "delete everything
 * not in this request" mode, so a partial sync can never wipe the source. With
 * `dryRun` the matching rows are counted but not deleted.
 */
export async function sweepUnseenPushDocuments(
  dataSourceId: string,
  since: Date,
  opts: { dryRun?: boolean } = {},
): Promise<SweepResult> {
  const dryRun = opts.dryRun ?? false;
  const unseen = and(
    eq(sourceDocument.dataSourceId, dataSourceId),
    or(isNull(sourceDocument.lastSeenAt), lt(sourceDocument.lastSeenAt, since)),
  );

  if (dryRun) {
    const [{ total } = { total: 0 }] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(sourceDocument)
      .where(unseen);
    return { deleted: total, collectionId: null, dryRun: true };
  }

  const deleted = await db
    .delete(sourceDocument)
    .where(unseen)
    .returning({ collectionId: sourceDocument.collectionId });
  const collectionId = deleted[0]?.collectionId ?? null;
  if (collectionId) await enqueueReconcileForCollections([collectionId]);
  return { deleted: deleted.length, collectionId, dryRun: false };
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

// ---------------------------------------------------------------------------
// Curated (OKF) documents — share the row write + drain with push, but resolve
// their own (`kind='curated'`) context so the REST push routes can never reach
// a curated source. See docs/curated-knowledge.md.
// ---------------------------------------------------------------------------

type CuratedCtx = { collectionId: string; embeddingModelId: string; paused: boolean };

/**
 * Resolve the collection + embedding model for a CURATED data source. Mirrors
 * `resolvePushCtx` but asserts `kind='curated'`, keeping curated and push
 * sources on separate resolvers.
 */
export async function resolveCuratedCtx(dataSourceId: string): Promise<CuratedCtx> {
  const [ctx] = await db
    .select({
      collectionId: collection.id,
      embeddingModelId: collection.embeddingModelId,
      paused: dataSource.paused,
    })
    .from(dataSource)
    .innerJoin(collection, eq(collection.id, dataSource.collectionId))
    .where(and(eq(dataSource.id, dataSourceId), eq(dataSource.kind, "curated")))
    .limit(1);
  if (!ctx) throw new Error(`curated data_source ${dataSourceId} not found`);
  return ctx;
}

/**
 * Map OKF frontmatter `timestamp` to the modified date that drives recency
 * (`resolvePageDates` only understands crawl date signals, not OKF's key).
 * Returns empty dates when the timestamp is absent or unparseable.
 */
function curatedDates(frontmatter: CuratedDocUpsert["frontmatter"]): PageDates {
  const ts = toIsoDate(frontmatter.timestamp);
  if (!ts) return { publishedAt: null, modifiedAt: null, dateSources: null };
  return { publishedAt: null, modifiedAt: ts, dateSources: null };
}

/**
 * Upsert one curated (OKF) document. Validates the concept id, maps OKF
 * frontmatter + body onto a `source_document` row (kind `curated`), and stores
 * the frontmatter verbatim in `metadata` (unknown keys preserved for export
 * round-trip). Does NOT enqueue the drain — the caller does, gated on
 * `needsDrain`, so a bundle import enqueues once. Internal-link reconciliation
 * is a separate step run after the full concept set exists (see links.ts).
 */
export async function upsertCuratedDoc(
  dataSourceId: string,
  input: CuratedDocUpsert,
  ctx?: CuratedCtx,
): Promise<UpsertRawOutcome> {
  const resolvedCtx = ctx ?? (await resolveCuratedCtx(dataSourceId));
  const parts = validateConceptId(input.conceptId);
  const title = input.frontmatter.title ?? parts.leaf;
  const uri = typeof input.frontmatter.resource === "string" ? input.frontmatter.resource : null;
  return writeSourceDocumentRow(
    dataSourceId,
    "curated",
    {
      externalId: input.conceptId,
      title,
      uri,
      path: parts.dir,
      markdown: input.body,
      mimeType: "text/markdown",
      metadata: input.frontmatter,
      // OKF frontmatter `tags` are free-form labels; normalize to vocabulary
      // keys and materialize as filterable rows (unapproved ones soft-drop).
      // The verbatim labels stay in `metadata` for export round-trip.
      ...(Array.isArray(input.frontmatter.tags)
        ? { tags: input.frontmatter.tags.map((t) => vocabularyKey(t)) }
        : {}),
    },
    resolvedCtx,
    {
      dates: curatedDates(input.frontmatter),
      // OKF `integrity` is a per-document provenance tier the operator assigns
      // (see docs/curated-knowledge.md). Stored verbatim in `metadata` too, so a
      // change to it shifts the row hash and the update fires.
      authorityTier: curatedIntegrity(input.frontmatter),
    },
  );
}

/** Read + validate the optional OKF `integrity` frontmatter key as a tier. */
function curatedIntegrity(frontmatter: CuratedDocUpsert["frontmatter"]): AuthorityTier | undefined {
  const raw = frontmatter.integrity;
  return typeof raw === "string" && (AUTHORITY_TIERS as readonly string[]).includes(raw)
    ? (raw as AuthorityTier)
    : undefined;
}

export type CuratedDocRow = {
  id: string;
  conceptId: string;
  title: string | null;
  uri: string | null;
  body: string;
  /** Verbatim OKF frontmatter as stored in `metadata`. */
  frontmatter: Record<string, unknown>;
  /** Content date from OKF frontmatter signals — usually null for curated docs. */
  modifiedAt: Date | null;
  /** Wall-clock edit time — bumped on every save; the editor's "Sparad" stamp. */
  updatedAt: Date;
  status: SourceDocumentStatus;
};

function toCuratedDocRow(row: {
  id: string;
  externalId: string;
  title: string | null;
  uri: string | null;
  rawText: string | null;
  metadata: Record<string, unknown> | null;
  modifiedAt: Date | null;
  updatedAt: Date;
  status: SourceDocumentStatus;
}): CuratedDocRow {
  return {
    id: row.id,
    conceptId: row.externalId,
    title: row.title,
    uri: row.uri,
    body: row.rawText ?? "",
    frontmatter: row.metadata ?? {},
    modifiedAt: row.modifiedAt,
    updatedAt: row.updatedAt,
    status: row.status,
  };
}

const curatedDocColumns = {
  id: sourceDocument.id,
  externalId: sourceDocument.externalId,
  title: sourceDocument.title,
  uri: sourceDocument.uri,
  rawText: sourceDocument.rawText,
  metadata: sourceDocument.metadata,
  modifiedAt: sourceDocument.modifiedAt,
  updatedAt: sourceDocument.updatedAt,
  status: sourceDocument.status,
} as const;

/** All curated docs of a source, concept-id ordered — backs export + rename rewrite. */
export async function loadCuratedDocs(dataSourceId: string): Promise<CuratedDocRow[]> {
  const rows = await db
    .select(curatedDocColumns)
    .from(sourceDocument)
    .where(eq(sourceDocument.dataSourceId, dataSourceId))
    .orderBy(sourceDocument.externalId);
  return rows.map(toCuratedDocRow);
}

/** One curated doc by concept id, or null — backs the editor's load. */
export async function getCuratedDoc(
  dataSourceId: string,
  conceptId: string,
): Promise<CuratedDocRow | null> {
  const [row] = await db
    .select(curatedDocColumns)
    .from(sourceDocument)
    .where(
      and(eq(sourceDocument.dataSourceId, dataSourceId), eq(sourceDocument.externalId, conceptId)),
    )
    .limit(1);
  return row ? toCuratedDocRow(row) : null;
}

/** Delete one curated doc by concept id (cascades chunks + relations). */
export async function deleteCuratedDoc(
  dataSourceId: string,
  conceptId: string,
): Promise<DeletePushDocumentResult> {
  return deletePushDocument(dataSourceId, conceptId);
}

/**
 * Import sync sweep: delete every curated doc in the source whose concept id is
 * NOT in `keep` (i.e. removed from the bundle). Cascades chunks + relations and
 * enqueues reconcile when anything was deleted — so a deletion-only import still
 * drops the removed chunks from Tier-2 even though no drain runs. An empty
 * `keep` deletes all docs in the source (an empty bundle).
 */
export async function sweepCuratedDocs(
  dataSourceId: string,
  keep: string[],
): Promise<SweepResult & { docs: { id: string; conceptId: string }[] }> {
  const conds = [eq(sourceDocument.dataSourceId, dataSourceId)];
  if (keep.length > 0) conds.push(notInArray(sourceDocument.externalId, keep));
  const deleted = await db
    .delete(sourceDocument)
    .where(and(...conds))
    .returning({
      id: sourceDocument.id,
      externalId: sourceDocument.externalId,
      collectionId: sourceDocument.collectionId,
    });
  const collectionId = deleted[0]?.collectionId ?? null;
  if (collectionId) await enqueueReconcileForCollections([collectionId]);
  return {
    deleted: deleted.length,
    collectionId,
    dryRun: false,
    docs: deleted.map((d) => ({ id: d.id, conceptId: d.externalId })),
  };
}

/**
 * The same sweep, restricted to a set of concept ids the caller OWNS. A bundle
 * apply passes the documents its manifest declares, so a document the operator
 * added to the same curated source is never swept: membership is not divergence.
 */
export async function sweepCuratedDocsWithin(
  dataSourceId: string,
  scope: string[],
  keep: string[],
): Promise<SweepResult & { docs: { id: string; conceptId: string }[] }> {
  const drop = scope.filter((id) => !keep.includes(id));
  if (drop.length === 0) {
    return { deleted: 0, collectionId: null, dryRun: false, docs: [] };
  }
  const deleted = await db
    .delete(sourceDocument)
    .where(
      and(eq(sourceDocument.dataSourceId, dataSourceId), inArray(sourceDocument.externalId, drop)),
    )
    .returning({
      id: sourceDocument.id,
      externalId: sourceDocument.externalId,
      collectionId: sourceDocument.collectionId,
    });
  const collectionId = deleted[0]?.collectionId ?? null;
  if (collectionId) await enqueueReconcileForCollections([collectionId]);
  return {
    deleted: deleted.length,
    collectionId,
    dryRun: false,
    docs: deleted.map((d) => ({ id: d.id, conceptId: d.externalId })),
  };
}

export type RenameCuratedDocResult =
  | { kind: "renamed"; collectionId: string; docId: string; reembed: boolean }
  | { kind: "not-found" }
  | { kind: "collision" };

/**
 * Move a curated doc to a new concept id in one transaction. Updates
 * `external_id`, `path[]`, `path_text`, `title`, the row `content_hash`, and
 * `updated_at`; rejects a `newConceptId` that collides with another doc in the
 * source. The effective title is the explicit frontmatter `title` if set, else
 * the new leaf — when it changes, the doc is flipped back to `pending` so the
 * drain re-embeds (chunks carry a `# {title}` header); otherwise the move is
 * presentational and keeps `ready`/chunks. Inbound-link rewriting is the
 * caller's job (it needs the link parser).
 */
export async function renameCuratedDoc(
  dataSourceId: string,
  oldConceptId: string,
  newConceptId: string,
): Promise<RenameCuratedDocResult> {
  const newParts = validateConceptId(newConceptId);
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: sourceDocument.id,
        collectionId: sourceDocument.collectionId,
        title: sourceDocument.title,
        uri: sourceDocument.uri,
        mimeType: sourceDocument.mimeType,
        rawText: sourceDocument.rawText,
        metadata: sourceDocument.metadata,
      })
      .from(sourceDocument)
      .where(
        and(
          eq(sourceDocument.dataSourceId, dataSourceId),
          eq(sourceDocument.externalId, oldConceptId),
        ),
      )
      .limit(1)
      .for("update");
    if (!existing) return { kind: "not-found" };

    if (oldConceptId !== newConceptId) {
      const [clash] = await tx
        .select({ id: sourceDocument.id })
        .from(sourceDocument)
        .where(
          and(
            eq(sourceDocument.dataSourceId, dataSourceId),
            eq(sourceDocument.externalId, newConceptId),
          ),
        )
        .limit(1);
      if (clash) return { kind: "collision" };
    }

    const metadata = (existing.metadata as Record<string, unknown> | null) ?? undefined;
    const fmTitle = metadata?.title;
    const newTitle = typeof fmTitle === "string" && fmTitle.length > 0 ? fmTitle : newParts.leaf;
    const reembed = newTitle !== existing.title;
    const path = newParts.dir;
    const pathValue = path.length > 0 ? path : null;
    const pathText = pathTextOf(path);
    const now = new Date();
    const newRowHash = rowHash({
      externalId: newConceptId,
      title: newTitle,
      uri: existing.uri,
      pathText,
      mimeType: existing.mimeType,
      text: existing.rawText ?? "",
      metadata,
    });

    await tx
      .update(sourceDocument)
      .set({
        externalId: newConceptId,
        title: newTitle,
        path: pathValue,
        pathText,
        contentHash: newRowHash,
        updatedAt: now,
        ...(reembed ? { status: "pending" as const, indexedAt: null, error: null } : {}),
      })
      .where(eq(sourceDocument.id, existing.id));

    return { kind: "renamed", collectionId: existing.collectionId, docId: existing.id, reembed };
  });
}

/**
 * Reconcile a curated doc's internal links into `source_document_relation`
 * (`relationType='related'`). `targetConceptIds` is the doc's resolved OKF link
 * targets (from `extractOkfLinks`); only those that map to an existing doc in
 * the same source become relations. Stale `related` rows where this doc is the
 * parent are dropped. Broken links (no such target doc) are tolerated — they
 * simply produce no relation. Self-links are ignored by the parser.
 */
export async function reconcileCuratedDocRelations(
  dataSourceId: string,
  docId: string,
  targetConceptIds: string[],
): Promise<void> {
  const unique = [...new Set(targetConceptIds)];
  const targets = unique.length
    ? await db
        .select({ id: sourceDocument.id })
        .from(sourceDocument)
        .where(
          and(
            eq(sourceDocument.dataSourceId, dataSourceId),
            inArray(sourceDocument.externalId, unique),
          ),
        )
    : [];
  const childIds = targets.map((t) => t.id).filter((id) => id !== docId);

  await db.transaction(async (tx) => {
    await tx
      .delete(sourceDocumentRelation)
      .where(
        and(
          eq(sourceDocumentRelation.parentDocumentId, docId),
          eq(sourceDocumentRelation.relationType, "related"),
        ),
      );
    if (childIds.length > 0) {
      await tx
        .insert(sourceDocumentRelation)
        .values(
          childIds.map((childDocumentId) => ({
            parentDocumentId: docId,
            childDocumentId,
            relationType: "related" as const,
          })),
        )
        .onConflictDoNothing();
    }
  });
}
