/**
 * Service layer for crawl_source. Each source belongs to a Collection via
 * `collection_source` (m:n). Phase 1 always inserts the link row when a
 * source is created from `/api/collections/:slug/sources` so the source is
 * always reachable from a Collection.
 *
 * Refresh cadence is not per-source — the deployment-wide sweep
 * (`src/lib/queue/refresh-sweep.ts`) picks any source whose
 * `next_refresh_at` is in the past and enqueues a `run-once` job. New
 * sources get `next_refresh_at = NOW() + jitter(0, 30min)` so the first
 * sweep tick after insert refreshes them promptly.
 */
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  collection,
  collectionSource,
  crawlRun,
  crawlSource,
  embeddingModel,
  page,
  usageEvent,
} from "@/lib/db/schema";
import { tableNameForDim } from "@/lib/db/chunk-embedding-tables";
import { encryptString } from "@/lib/crypto/encryption";
import type { CrawlRunRow, CrawlSourceRow, PageRow } from "@/lib/providers/types";

/**
 * Minimum cadence we accept from the API/UI. Five minutes is the floor —
 * below that the per-source nextRefreshAt gate stops being meaningful
 * relative to the sweep tick + worker latency.
 */
export const MIN_REFRESH_INTERVAL_MINUTES = 5;
/** Thirty days. Sources that move less often should be deleted, not idled. */
export const MAX_REFRESH_INTERVAL_MINUTES = 60 * 24 * 30;

function clampRefreshInterval(value: number): number {
  if (!Number.isFinite(value)) return 1440;
  const rounded = Math.round(value);
  if (rounded < MIN_REFRESH_INTERVAL_MINUTES) return MIN_REFRESH_INTERVAL_MINUTES;
  if (rounded > MAX_REFRESH_INTERVAL_MINUTES) return MAX_REFRESH_INTERVAL_MINUTES;
  return rounded;
}

export type CreateCrawlSourceInput = {
  url: string;
  crawlType: "crawl" | "sitemap";
  depth: number;
  refreshIntervalMinutes?: number;
  httpAuth?: { user: string; password: string } | null;
};

export type CrawlSourcePublic = Omit<CrawlSourceRow, "httpAuthPassEncrypted">;

/**
 * Result of `createCrawlSourceForCollection`. `reused: true` means the URL +
 * crawl config + embedding-model already matched an existing source linked
 * to another Collection, and we just added a new `collection_source` link
 * instead of inserting a duplicate `crawl_source` row. The new Collection
 * inherits the existing pages/chunks/embeddings immediately.
 */
export type CreateCrawlSourceResult = {
  source: CrawlSourcePublic;
  reused: boolean;
};

function toPublic(row: CrawlSourceRow): CrawlSourcePublic {
  const { httpAuthPassEncrypted: _drop, ...rest } = row;
  return rest;
}

async function loadCollectionBySlug(slug: string) {
  const [row] = await db
    .select({ id: collection.id })
    .from(collection)
    .where(eq(collection.slug, slug))
    .limit(1);
  return row ?? null;
}

export async function createCrawlSourceForCollection(
  collectionSlug: string,
  input: CreateCrawlSourceInput,
): Promise<CreateCrawlSourceResult> {
  const httpAuthUser = input.httpAuth?.user ?? null;
  const httpAuthPassEncrypted = input.httpAuth ? encryptString(input.httpAuth.password) : null;
  const authClause =
    httpAuthUser === null
      ? sql`${crawlSource.httpAuthUser} IS NULL`
      : eq(crawlSource.httpAuthUser, httpAuthUser);

  // The dedup probe + insert must happen in the same transaction so a
  // concurrent caller can't slip a duplicate row in between the lookup
  // and the insert. The collection_source composite PK gives us natural
  // idempotency for the "same collection re-registers" case.
  const { row, reused } = await db.transaction(async (tx) => {
    const [c] = await tx
      .select({ id: collection.id, embeddingModelId: collection.embeddingModelId })
      .from(collection)
      .where(eq(collection.slug, collectionSlug))
      .limit(1);
    if (!c) throw new Error(`collection ${collectionSlug} not found`);

    // Probe 1 — orphan match. A source created without a collection link
    // (via `createOrphanCrawlSource`) has no model pin yet; if its config
    // matches, we adopt it by adding the link. This is how the operator
    // path of "set up a crawl now, link to a collection later" works.
    const [orphan] = await tx
      .select({ source: crawlSource })
      .from(crawlSource)
      .leftJoin(collectionSource, eq(collectionSource.crawlSourceId, crawlSource.id))
      .where(
        and(
          eq(crawlSource.url, input.url),
          eq(crawlSource.crawlType, input.crawlType),
          eq(crawlSource.depth, input.depth),
          authClause,
          sql`${collectionSource.crawlSourceId} IS NULL`,
        ),
      )
      .limit(1);
    if (orphan) {
      await tx
        .insert(collectionSource)
        .values({ collectionId: c.id, crawlSourceId: orphan.source.id });
      return { row: orphan.source, reused: true };
    }

    // Probe 2 — same model. Is there already a crawl_source with this URL
    // + crawl config linked to ANY collection using the same embedding
    // model? Embedding model is part of the key because chunk embeddings
    // are model-specific — sharing a source across models would silently
    // use the wrong embeddings (processCrawlRun picks "first linked
    // collection's model"). httpAuthUser equality is the proxy for
    // credential match; passwords are encrypted at rest and can't be
    // compared directly.
    const [existing] = await tx
      .select({ source: crawlSource })
      .from(crawlSource)
      .innerJoin(collectionSource, eq(collectionSource.crawlSourceId, crawlSource.id))
      .innerJoin(collection, eq(collection.id, collectionSource.collectionId))
      .where(
        and(
          eq(crawlSource.url, input.url),
          eq(crawlSource.crawlType, input.crawlType),
          eq(crawlSource.depth, input.depth),
          authClause,
          eq(collection.embeddingModelId, c.embeddingModelId),
        ),
      )
      .limit(1);

    if (existing) {
      // Reuse path: leave the source row's credentials alone (caller's
      // values are ignored — see plan rationale). Insert the
      // collection_source link; ON CONFLICT DO NOTHING handles the
      // same-collection-re-registers idempotent case.
      await tx
        .insert(collectionSource)
        .values({ collectionId: c.id, crawlSourceId: existing.source.id })
        .onConflictDoNothing();
      return { row: existing.source, reused: true };
    }

    const [inserted] = await tx
      .insert(crawlSource)
      .values({
        url: input.url,
        crawlType: input.crawlType,
        depth: input.depth,
        ...(input.refreshIntervalMinutes !== undefined
          ? { refreshIntervalMinutes: clampRefreshInterval(input.refreshIntervalMinutes) }
          : {}),
        httpAuthUser,
        httpAuthPassEncrypted,
        // First sweep tick (≤1 min) picks the new source up. Jitter so
        // bulk-imports don't all refresh at the same instant.
        nextRefreshAt: sql`NOW() + (random() * interval '30 minutes')`,
      })
      .returning();
    if (!inserted) throw new Error("insert returned no row");

    await tx.insert(collectionSource).values({
      collectionId: c.id,
      crawlSourceId: inserted.id,
    });

    return { row: inserted, reused: false };
  });

  return { source: toPublic(row), reused };
}

/**
 * Create a CrawlSource without linking it to any Collection. The source is
 * inert — the sweep can't crawl it (processCrawlRun requires a linked
 * collection to resolve an embedding model), so it sits in the registry
 * until an operator later adds it to a collection (autocomplete picks
 * orphan matches and creates the link).
 *
 * Dedups against existing orphan rows with the same url/crawl-config so
 * repeated standalone-create calls don't multiply rows.
 */
export async function createOrphanCrawlSource(
  input: CreateCrawlSourceInput,
): Promise<CreateCrawlSourceResult> {
  const httpAuthUser = input.httpAuth?.user ?? null;
  const httpAuthPassEncrypted = input.httpAuth ? encryptString(input.httpAuth.password) : null;
  const authClause =
    httpAuthUser === null
      ? sql`${crawlSource.httpAuthUser} IS NULL`
      : eq(crawlSource.httpAuthUser, httpAuthUser);

  const { row, reused } = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ source: crawlSource })
      .from(crawlSource)
      .leftJoin(collectionSource, eq(collectionSource.crawlSourceId, crawlSource.id))
      .where(
        and(
          eq(crawlSource.url, input.url),
          eq(crawlSource.crawlType, input.crawlType),
          eq(crawlSource.depth, input.depth),
          authClause,
          sql`${collectionSource.crawlSourceId} IS NULL`,
        ),
      )
      .limit(1);
    if (existing) return { row: existing.source, reused: true };

    const [inserted] = await tx
      .insert(crawlSource)
      .values({
        url: input.url,
        crawlType: input.crawlType,
        depth: input.depth,
        ...(input.refreshIntervalMinutes !== undefined
          ? { refreshIntervalMinutes: clampRefreshInterval(input.refreshIntervalMinutes) }
          : {}),
        httpAuthUser,
        httpAuthPassEncrypted,
        // Inert until linked — push the next refresh out so the sweep
        // doesn't keep skipping it. Refreshed-at gets reset on first link.
        nextRefreshAt: sql`NOW() + interval '30 days'`,
      })
      .returning();
    if (!inserted) throw new Error("insert returned no row");
    return { row: inserted, reused: false };
  });

  return { source: toPublic(row), reused };
}

/**
 * Deployment-wide list of every CrawlSource for the top-level /sources view.
 * Joins each source's collections + a 30-day embedding cost rollup so the
 * index page can render "in N collections" and "cost (30d)" without N+1.
 */
export type CrawlSourceWithCollectionRefs = CrawlSourcePublic & {
  collections: { id: string; slug: string; name: string }[];
  /** Sum of usage_event.cost_total in the past 30 days, dominant currency. */
  embedCost30d: number;
  /** ISO-4217 of the dominant currency, or null when nothing was billed. */
  embedCostCurrency: string | null;
};

const COST_WINDOW_DAYS = 30;

export async function listAllCrawlSources(): Promise<CrawlSourceWithCollectionRefs[]> {
  const rows = await db.select().from(crawlSource).orderBy(desc(crawlSource.createdAt));
  if (rows.length === 0) return [];

  const links = await db
    .select({
      sourceId: collectionSource.crawlSourceId,
      id: collection.id,
      slug: collection.slug,
      name: collection.name,
    })
    .from(collectionSource)
    .innerJoin(collection, eq(collection.id, collectionSource.collectionId));
  const linksBySource = new Map<string, { id: string; slug: string; name: string }[]>();
  for (const link of links) {
    const arr = linksBySource.get(link.sourceId) ?? [];
    arr.push({ id: link.id, slug: link.slug, name: link.name });
    linksBySource.set(link.sourceId, arr);
  }

  // Cost rollup: one grouped query across all sources. Group by source +
  // currency so a multi-currency source picks the dominant bucket in JS.
  // The TS filter prunes ~all of usage_event for typical deployments —
  // usage_event_phase_ts_idx supports the (callPhase, ts) lookup.
  const since = new Date(Date.now() - COST_WINDOW_DAYS * 24 * 60 * 60_000);
  const costRows = await db
    .select({
      sourceId: crawlRun.crawlSourceId,
      currency: usageEvent.costCurrency,
      total: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
    })
    .from(usageEvent)
    .innerJoin(crawlRun, eq(crawlRun.id, usageEvent.crawlRunId))
    .where(
      and(
        eq(usageEvent.callPhase, "crawl-embed"),
        gte(usageEvent.ts, since),
        sql`${usageEvent.costCurrency} IS NOT NULL`,
      ),
    )
    .groupBy(crawlRun.crawlSourceId, usageEvent.costCurrency);
  const costBySource = new Map<string, { currency: string; total: number }>();
  for (const r of costRows) {
    if (!r.currency) continue;
    const existing = costBySource.get(r.sourceId);
    if (!existing || r.total > existing.total) {
      costBySource.set(r.sourceId, { currency: r.currency, total: r.total });
    }
  }

  return rows.map((row) => {
    const cost = costBySource.get(row.id);
    return {
      ...toPublic(row),
      collections: linksBySource.get(row.id) ?? [],
      embedCost30d: cost?.total ?? 0,
      embedCostCurrency: cost?.currency ?? null,
    };
  });
}

export async function listCrawlSourcesForCollection(
  collectionSlug: string,
): Promise<CrawlSourcePublic[]> {
  const c = await loadCollectionBySlug(collectionSlug);
  if (!c) return [];

  const rows = await db
    .select({ source: crawlSource })
    .from(collectionSource)
    .innerJoin(crawlSource, eq(crawlSource.id, collectionSource.crawlSourceId))
    .where(eq(collectionSource.collectionId, c.id));

  return rows.map((r) => toPublic(r.source));
}

export async function loadCrawlSourceInCollection(
  collectionSlug: string,
  sourceId: string,
): Promise<CrawlSourceRow | null> {
  const c = await loadCollectionBySlug(collectionSlug);
  if (!c) return null;

  const [row] = await db
    .select({ source: crawlSource })
    .from(collectionSource)
    .innerJoin(crawlSource, eq(crawlSource.id, collectionSource.crawlSourceId))
    .where(
      and(eq(collectionSource.collectionId, c.id), eq(collectionSource.crawlSourceId, sourceId)),
    )
    .limit(1);

  return row?.source ?? null;
}

export type UpdateCrawlSourceInput = {
  url?: string;
  crawlType?: "crawl" | "sitemap";
  depth?: number;
  refreshIntervalMinutes?: number;
  /** undefined = don't touch; null = clear basic auth; object = replace. */
  httpAuth?: { user: string; password: string } | null;
};

/**
 * Patch-update a CrawlSource. Refresh cadence is deployment-wide (see the
 * sweep job) so this never touches a scheduler.
 */
export async function updateCrawlSource(
  id: string,
  input: UpdateCrawlSourceInput,
): Promise<CrawlSourcePublic | null> {
  const [existing] = await db.select().from(crawlSource).where(eq(crawlSource.id, id)).limit(1);
  if (!existing) return null;

  const patch: Partial<typeof crawlSource.$inferInsert> = {};
  if (input.url !== undefined) patch.url = input.url;
  if (input.crawlType !== undefined) patch.crawlType = input.crawlType;
  if (input.depth !== undefined) patch.depth = input.depth;
  if (input.refreshIntervalMinutes !== undefined) {
    patch.refreshIntervalMinutes = clampRefreshInterval(input.refreshIntervalMinutes);
  }
  if (input.httpAuth !== undefined) {
    if (input.httpAuth === null) {
      patch.httpAuthUser = null;
      patch.httpAuthPassEncrypted = null;
    } else {
      patch.httpAuthUser = input.httpAuth.user;
      patch.httpAuthPassEncrypted = encryptString(input.httpAuth.password);
    }
  }

  const [updated] =
    Object.keys(patch).length > 0
      ? await db.update(crawlSource).set(patch).where(eq(crawlSource.id, id)).returning()
      : [existing];

  return updated ? toPublic(updated) : null;
}

/** Distinguishes "no such id" from "still linked to N collections" for the REST layer. */
export type DeleteCrawlSourceResult =
  | { kind: "deleted" }
  | { kind: "not-found" }
  | { kind: "still-linked"; linkedCollectionIds: string[] };

/**
 * Result of removing a source's link from one Collection. If the source has
 * no more `collection_source` rows after the unlink, we go ahead and delete
 * it (and cascade pages/runs/embeddings via the FKs). Otherwise it stays
 * alive for the remaining Collections.
 */
export type UnlinkSourceResult =
  | { kind: "unlinked"; remainingLinkCount: number }
  | { kind: "unlinked-and-deleted" }
  | { kind: "not-linked" };

export async function unlinkSourceFromCollection(
  collectionSlug: string,
  sourceId: string,
): Promise<UnlinkSourceResult> {
  const c = await loadCollectionBySlug(collectionSlug);
  if (!c) return { kind: "not-linked" };

  const deleted = await db
    .delete(collectionSource)
    .where(
      and(eq(collectionSource.collectionId, c.id), eq(collectionSource.crawlSourceId, sourceId)),
    )
    .returning({ crawlSourceId: collectionSource.crawlSourceId });
  if (deleted.length === 0) return { kind: "not-linked" };

  const remaining = await db
    .select({ id: collectionSource.crawlSourceId })
    .from(collectionSource)
    .where(eq(collectionSource.crawlSourceId, sourceId));

  if (remaining.length === 0) {
    await db.delete(crawlSource).where(eq(crawlSource.id, sourceId));
    return { kind: "unlinked-and-deleted" };
  }
  return { kind: "unlinked", remainingLinkCount: remaining.length };
}

/**
 * Delete a CrawlSource only when no Collection references it. Operators
 * unlink first by deleting the referencing Collection(s); this is
 * deliberate so a Collection delete never accidentally wipes content that
 * other Collections still rely on.
 *
 * On `deleted`, the source row goes plus everything that CASCADEs from
 * it: `crawl_run`, `page`, `chunk`, and `chunk_embedding_{dim}` rows
 * (via the FK chain).
 */
export async function deleteCrawlSource(id: string): Promise<DeleteCrawlSourceResult> {
  // FK check first — better UX than letting the operator's DELETE fail
  // with a raw 23503 and no list of who's still referencing the source.
  const links = await db
    .select({ collectionId: collectionSource.collectionId })
    .from(collectionSource)
    .where(eq(collectionSource.crawlSourceId, id));
  if (links.length > 0) {
    return { kind: "still-linked", linkedCollectionIds: links.map((l) => l.collectionId) };
  }

  const deleted = await db
    .delete(crawlSource)
    .where(eq(crawlSource.id, id))
    .returning({ id: crawlSource.id });
  return deleted.length > 0 ? { kind: "deleted" } : { kind: "not-found" };
}

/**
 * Top-level source lookup by id (not collection-scoped). Returns the
 * source plus the list of Collections it's linked to — the Source detail
 * page needs both for the back-link affordance and the "in N Collections"
 * badge.
 */
export type CrawlSourceWithCollections = CrawlSourcePublic & {
  collections: { id: string; slug: string; name: string }[];
};

export async function loadCrawlSource(id: string): Promise<CrawlSourceWithCollections | null> {
  const [row] = await db.select().from(crawlSource).where(eq(crawlSource.id, id)).limit(1);
  if (!row) return null;

  const linkedRows = await db
    .select({
      id: collection.id,
      slug: collection.slug,
      name: collection.name,
    })
    .from(collectionSource)
    .innerJoin(collection, eq(collection.id, collectionSource.collectionId))
    .where(eq(collectionSource.crawlSourceId, id));

  return { ...toPublic(row), collections: linkedRows };
}

/**
 * Pages currently indexed for a source. Used by the Source detail page's
 * "Indexed pages" table. Paginated — a healthy crawl can produce thousands.
 */
export async function listPagesForSource(
  sourceId: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<PageRow[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  return db
    .select()
    .from(page)
    .where(eq(page.sourceCrawlSourceId, sourceId))
    .orderBy(desc(page.fetchedAt))
    .limit(limit)
    .offset(offset);
}

export type SourceStats = {
  totalPagesIndexed: number;
  lastRun: CrawlRunRow | null;
  runsTotal: number;
  runsFailed: number;
  /** Sum of crawl-embed `cost_total` in the past 30 days, dominant currency. */
  embedCost30d: number;
  /** Cost of `lastRun` only — null when no run has billed any embeddings. */
  embedCostLastRun: number | null;
  /** ISO-4217 of the dominant currency. Null when nothing was billed. */
  embedCostCurrency: string | null;
};

/**
 * Aggregate stats shown in the tiles at the top of the Source detail page.
 * `page` count is FK-indexed, `crawl_run` aggregate groups on `crawl_source_id`,
 * cost rollups join usage_event by run id. All small queries.
 */
export async function sourceStats(sourceId: string): Promise<SourceStats> {
  const [pageCountRow] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(page)
    .where(eq(page.sourceCrawlSourceId, sourceId));
  const totalPagesIndexed = pageCountRow?.count ?? 0;

  const [runAggRow] = await db
    .select({
      total: sql<number>`COUNT(*)::int`,
      failed: sql<number>`COUNT(*) FILTER (WHERE ${crawlRun.status} = 'failed')::int`,
    })
    .from(crawlRun)
    .where(eq(crawlRun.crawlSourceId, sourceId));

  const [lastRun] = await db
    .select()
    .from(crawlRun)
    .where(eq(crawlRun.crawlSourceId, sourceId))
    .orderBy(desc(crawlRun.createdAt))
    .limit(1);

  // Cost rollup over the past 30 days. Group by currency so we can pick
  // the dominant bucket — multi-currency on a single source is an edge case.
  // Window matches the /sources index column so the two views agree.
  const since = new Date(Date.now() - COST_WINDOW_DAYS * 24 * 60 * 60_000);
  const costRows = await db
    .select({
      currency: usageEvent.costCurrency,
      total: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
    })
    .from(usageEvent)
    .innerJoin(crawlRun, eq(crawlRun.id, usageEvent.crawlRunId))
    .where(
      and(
        eq(crawlRun.crawlSourceId, sourceId),
        eq(usageEvent.callPhase, "crawl-embed"),
        gte(usageEvent.ts, since),
        sql`${usageEvent.costCurrency} IS NOT NULL`,
      ),
    )
    .groupBy(usageEvent.costCurrency)
    .orderBy(desc(sql<number>`SUM(${usageEvent.costTotal})`));
  const dominantCost = costRows[0] ?? null;

  // Last-run cost: same query scoped to the lastRun id only.
  let embedCostLastRun: number | null = null;
  if (lastRun && dominantCost) {
    const [lastCostRow] = await db
      .select({
        total: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
      })
      .from(usageEvent)
      .where(
        and(
          eq(usageEvent.crawlRunId, lastRun.id),
          eq(usageEvent.callPhase, "crawl-embed"),
          eq(usageEvent.costCurrency, dominantCost.currency!),
        ),
      );
    embedCostLastRun = lastCostRow?.total ?? 0;
  }

  return {
    totalPagesIndexed,
    lastRun: lastRun ?? null,
    runsTotal: runAggRow?.total ?? 0,
    runsFailed: runAggRow?.failed ?? 0,
    embedCost30d: dominantCost?.total ?? 0,
    embedCostLastRun,
    embedCostCurrency: dominantCost?.currency ?? null,
  };
}

/**
 * Lookup helper for the worker's self-healing path: does this source have
 * any Collection link rows?
 */
export async function crawlSourceHasCollectionLinks(id: string): Promise<boolean> {
  const [row] = await db
    .select({ exists: collectionSource.crawlSourceId })
    .from(collectionSource)
    .where(eq(collectionSource.crawlSourceId, id))
    .limit(1);
  return row !== undefined;
}

export type SourceEmbeddingModel = {
  id: string;
  name: string;
  modelName: string;
  dim: number;
};

/**
 * Distinct embedding models that have produced vectors for any of this
 * source's chunks. One source can carry embeddings for multiple models if
 * it's been linked to collections pinned to different models over its
 * lifetime — the old vectors stick around until the chunk row is deleted.
 *
 * Implementation: each `chunk_embedding_{dim}` table is queried only when
 * an `embedding_model` with that dim exists. The join walks
 * chunk_embedding → chunk → page filtered by `source_crawl_source_id`.
 */
export async function listEmbeddingModelsForSource(
  sourceId: string,
): Promise<SourceEmbeddingModel[]> {
  const models = await db
    .select({
      id: embeddingModel.id,
      name: embeddingModel.name,
      modelName: embeddingModel.modelName,
      dim: embeddingModel.dim,
    })
    .from(embeddingModel);
  if (models.length === 0) return [];

  const dims = Array.from(new Set(models.map((m) => m.dim)));
  const usedIds = new Set<string>();
  for (const dim of dims) {
    // tableNameForDim validates the integer; safe to interpolate as identifier.
    const tableSql = sql.raw(`"${tableNameForDim(dim)}"`);
    const result = await db.execute<{ embedding_model_id: string }>(sql`
      SELECT DISTINCT ce.embedding_model_id::text AS embedding_model_id
      FROM ${tableSql} ce
      JOIN chunk c ON c.id = ce.chunk_id
      JOIN page p ON p.id = c.page_id
      WHERE p.source_crawl_source_id = ${sourceId}
    `);
    for (const row of result) usedIds.add(row.embedding_model_id);
  }
  if (usedIds.size === 0) return [];
  return models.filter((m) => usedIds.has(m.id));
}
