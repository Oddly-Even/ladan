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
import { and, desc, eq, gte, inArray, sql, type SQL } from "drizzle-orm";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import { db } from "@/lib/db/client";
import {
  collection,
  collectionSource,
  crawlRun,
  crawlSource,
  dataSource,
  embeddingModel,
  providerCredential,
  sourceDocument,
  usageEvent,
} from "@/lib/db/schema";
import { DEFAULT_AUTHORITY_TIER, type AuthorityTier } from "@/lib/authority/tiers";
import { DEFAULT_SENSITIVITY, type SensitivityLevel } from "@/lib/confidentiality/levels";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import {
  ensureWebDataSourceForCollection,
  uniqueDataSourceSlug,
  webSourceSlug,
} from "@/lib/data-sources/data-sources";
import { deleteUploadedFilesForDataSource } from "@/lib/files/uploaded-files";
import { embedAndPersistPage } from "@/lib/indexer/embed-persist";
import { compareScopes, normalizeForLookup } from "@/lib/sources/normalize-url";
import { EXCLUDE_URL_PATTERN_MAX_LENGTH } from "@/lib/schemas/crawl-source";
import { piiFlaggedSql, type PiiFilter } from "@/lib/pii/list";
import { embedderForModelRow } from "@/lib/providers/resilient-embedder";

import {
  buildRobotsSnapshot,
  canonicalizeSourceUrl,
  isExcludedCrawlUrl,
  loadRobotsPolicyForUrl,
  normalizeExcludeUrlPatterns,
  type RobotsSnapshot,
} from "@oddly-even/kravla";
import { crawlerRuntime } from "@/lib/crawler-runtime";
import { encryptString } from "@/lib/crypto/encryption";
import type { CrawlRunRow, CrawlSourceRow, PageRow } from "@/lib/providers/types";
import { groupTagsByResourceId, listResourceTags, type ResourceTagRow } from "@/lib/resource-tags";

/**
 * Minimum cadence we accept from the API/UI. Five minutes is the floor —
 * below that the per-source nextRefreshAt gate stops being meaningful
 * relative to the sweep tick + worker latency.
 */
export const MIN_REFRESH_INTERVAL_MINUTES = 5;
/** Thirty days. Sources that move less often should be deleted, not idled. */
export const MAX_REFRESH_INTERVAL_MINUTES = 60 * 24 * 30;
const DEFAULT_CRAWL_SCOPE = "path_prefix" satisfies CreateCrawlSourceInput["crawlScope"];

function coerceDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function clampRefreshInterval(value: number): number {
  if (!Number.isFinite(value)) return 1440;
  const rounded = Math.round(value);
  if (rounded < MIN_REFRESH_INTERVAL_MINUTES) return MIN_REFRESH_INTERVAL_MINUTES;
  if (rounded > MAX_REFRESH_INTERVAL_MINUTES) return MAX_REFRESH_INTERVAL_MINUTES;
  return rounded;
}

export type CreateCrawlSourceInput = {
  url: string;
  crawlType: "crawl" | "sitemap" | "open_eplatform" | "feed" | "dcat";
  /** Friendly data-source name; falls back to the URL when omitted. */
  name?: string;
  depth: number;
  crawlScope?: "depth_limited" | "path_prefix";
  refreshIntervalMinutes?: number;
  /** False makes the source manual — crawled only on demand. Defaults to true. */
  autoRefresh?: boolean;
  httpAuth?: { user: string; password: string } | null;
  indexLinkedFiles?: boolean;
  indexLinkedDatasets?: boolean;
  excludeUrlPatterns?: string[];
  maxRequestsPerMinute?: number | null;
  requestDelaySeconds?: number | null;
  /**
   * Provenance tier for the created `data_source` (see
   * `src/lib/authority/tiers.ts`). Omit to take the column default
   * (`draft`); catalog connectors pass their declared tier.
   */
  authorityTier?: AuthorityTier;
};

/**
 * Behaviour flags for source creation (not stored data).
 * `canonicalize: false` skips the live redirect probe (`canonicalizeSourceUrl`)
 * and stores the URL exactly as given — used by the bulk import, where probing
 * every row would block the request for minutes.
 */
export type CreateCrawlSourceOptions = { canonicalize?: boolean };

export type CrawlSourcePublic = Omit<CrawlSourceRow, "httpAuthPassEncrypted">;

/**
 * Result of `createCrawlSourceForCollection`. `reused: true` means a source
 * with the same URL already existed and we just added a `collection_source`
 * link instead of inserting a duplicate row. The caller's crawlType/depth
 * are ignored when reusing — the existing source's config wins (operator
 * can edit it later from the source detail page).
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
  opts: CreateCrawlSourceOptions = {},
): Promise<CreateCrawlSourceResult> {
  const httpAuthUser = input.httpAuth?.user ?? null;
  const httpAuthPassEncrypted = input.httpAuth ? encryptString(input.httpAuth.password) : null;
  // The redirect probe is a live fetch — skipped for bulk imports where N probes
  // would block the request for minutes (the URL is stored as given instead).
  const canonicalUrl =
    opts.canonicalize === false
      ? input.url
      : await canonicalizeSourceUrl(input.url, crawlerRuntime());

  const { row, reused, collectionId } = await db.transaction(async (tx) => {
    const [c] = await tx
      .select({ id: collection.id })
      .from(collection)
      .where(eq(collection.slug, collectionSlug))
      .limit(1);
    if (!c) throw new Error(`collection ${collectionSlug} not found`);

    // URL-only dedup: one URL = one source. If a source already exists
    // for this URL, reuse it regardless of crawlType/depth/auth.
    const [existing] = await tx
      .select()
      .from(crawlSource)
      .where(eq(crawlSource.url, canonicalUrl))
      .limit(1);

    if (existing) {
      await tx
        .insert(collectionSource)
        .values({ collectionId: c.id, crawlSourceId: existing.id })
        .onConflictDoNothing();
      const existingName = input.name ?? existing.url;
      // Classification is per-source. Inherit it from a sibling link so the new
      // space-link matches the rest of the source rather than resetting to the
      // column defaults (an explicit `authorityTier` input still wins).
      const [sibling] = await tx
        .select({
          authorityTier: dataSource.authorityTier,
          sensitivity: dataSource.sensitivity,
        })
        .from(dataSource)
        .where(eq(dataSource.crawlSourceId, existing.id))
        .limit(1);
      await tx
        .insert(dataSource)
        .values({
          collectionId: c.id,
          kind: "web",
          name: existingName,
          slug: await uniqueDataSourceSlug(tx, c.id, webSourceSlug(existingName)),
          crawlSourceId: existing.id,
          ...(sibling
            ? { authorityTier: sibling.authorityTier, sensitivity: sibling.sensitivity }
            : {}),
          ...(input.authorityTier ? { authorityTier: input.authorityTier } : {}),
        })
        .onConflictDoNothing();
      return { row: existing, reused: true, collectionId: c.id };
    }

    const [inserted] = await tx
      .insert(crawlSource)
      .values({
        url: canonicalUrl,
        crawlType: input.crawlType,
        depth: input.depth,
        crawlScope: input.crawlScope ?? DEFAULT_CRAWL_SCOPE,
        ...(input.refreshIntervalMinutes !== undefined
          ? { refreshIntervalMinutes: clampRefreshInterval(input.refreshIntervalMinutes) }
          : {}),
        ...(input.autoRefresh !== undefined ? { autoRefresh: input.autoRefresh } : {}),
        httpAuthUser,
        httpAuthPassEncrypted,
        indexLinkedFiles: input.indexLinkedFiles ?? false,
        indexLinkedDatasets: input.indexLinkedDatasets ?? false,
        excludeUrlPatterns: normalizeExcludeUrlPatterns(input.excludeUrlPatterns),
        maxRequestsPerMinute: input.maxRequestsPerMinute ?? null,
        requestDelaySeconds: input.requestDelaySeconds ?? null,
        nextRefreshAt: sql`NOW() + (random() * interval '30 minutes')`,
      })
      .returning();
    if (!inserted) throw new Error("insert returned no row");

    await tx.insert(collectionSource).values({
      collectionId: c.id,
      crawlSourceId: inserted.id,
    });
    const name = input.name ?? inserted.url;
    await tx.insert(dataSource).values({
      collectionId: c.id,
      kind: "web",
      name,
      slug: await uniqueDataSourceSlug(tx, c.id, webSourceSlug(name)),
      crawlSourceId: inserted.id,
      ...(input.authorityTier ? { authorityTier: input.authorityTier } : {}),
    });

    return { row: inserted, reused: false, collectionId: c.id };
  });

  // A reused source may already have indexed pages — reconcile them into this
  // collection's derived tables. A brand-new source is empty (no-op until its
  // first crawl, which reconciles on completion).
  await enqueueReconcileForCollections([collectionId]);

  return { source: toPublic(row), reused };
}

/**
 * Create a CrawlSource without linking it to any Collection. The source is
 * inert — the sweep can't crawl it (processCrawlRun requires a linked
 * collection to resolve an embedding model), so it sits in the registry
 * until an operator later adds it to a collection.
 *
 * URL-only dedup: if a source with this URL already exists (linked or not),
 * return it rather than inserting a duplicate.
 */
export async function createOrphanCrawlSource(
  input: CreateCrawlSourceInput,
  opts: CreateCrawlSourceOptions = {},
): Promise<CreateCrawlSourceResult> {
  const httpAuthUser = input.httpAuth?.user ?? null;
  const httpAuthPassEncrypted = input.httpAuth ? encryptString(input.httpAuth.password) : null;
  const canonicalUrl =
    opts.canonicalize === false
      ? input.url
      : await canonicalizeSourceUrl(input.url, crawlerRuntime());

  const { row, reused } = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(crawlSource)
      .where(eq(crawlSource.url, canonicalUrl))
      .limit(1);
    if (existing) return { row: existing, reused: true };

    const [inserted] = await tx
      .insert(crawlSource)
      .values({
        url: canonicalUrl,
        crawlType: input.crawlType,
        depth: input.depth,
        crawlScope: input.crawlScope ?? DEFAULT_CRAWL_SCOPE,
        ...(input.refreshIntervalMinutes !== undefined
          ? { refreshIntervalMinutes: clampRefreshInterval(input.refreshIntervalMinutes) }
          : {}),
        ...(input.autoRefresh !== undefined ? { autoRefresh: input.autoRefresh } : {}),
        httpAuthUser,
        httpAuthPassEncrypted,
        indexLinkedFiles: input.indexLinkedFiles ?? false,
        indexLinkedDatasets: input.indexLinkedDatasets ?? false,
        excludeUrlPatterns: normalizeExcludeUrlPatterns(input.excludeUrlPatterns),
        maxRequestsPerMinute: input.maxRequestsPerMinute ?? null,
        requestDelaySeconds: input.requestDelaySeconds ?? null,
        nextRefreshAt: sql`NOW() + interval '30 days'`,
      })
      .returning();
    if (!inserted) throw new Error("insert returned no row");
    return { row: inserted, reused: false };
  });

  return { source: toPublic(row), reused };
}

export type CreateSubScopeInput = {
  /** The already-indexed crawl whose pages this sub-scope reuses. */
  parentCrawlSourceId: string;
  /** URL whose subtree the sub-scope covers. Must be under the parent's URL. */
  pathPrefix: string;
};

export type CreateSubScopeResult = {
  collectionId: string;
  pathPrefix: string;
  /** Number of the parent's existing pages copied into the target collection. */
  backfilledPages: number;
};

export type SubScopeDeps = {
  /** Test seam — defaults to building a real embedder from the credential. */
  embeddingModelFactory?: (credentialId: string, modelName: string) => Promise<EmbeddingModelV3>;
};

/**
 * Link an existing crawl to a (typically different, narrower) collection as a
 * **sub-scope**: only the parent's pages under `pathPrefix` enter the target
 * collection, and they are reused from what the parent already fetched — no
 * second network crawl. The parent's fetch settings govern; see
 * `process-run.ts` for how the prefix narrows the per-collection fan-out on
 * subsequent runs.
 *
 * Backfill copies the parent's existing in-scope `source_document` rows into
 * the target collection's data_source, re-chunking + embedding for the target
 * model. When the target shares the parent's embedding model every chunk is a
 * Tier-1 cache hit, so the backfill costs nothing.
 */
export async function createSubScopeForCollection(
  targetCollectionSlug: string,
  input: CreateSubScopeInput,
  deps: SubScopeDeps = {},
): Promise<CreateSubScopeResult> {
  const [parent] = await db
    .select()
    .from(crawlSource)
    .where(eq(crawlSource.id, input.parentCrawlSourceId))
    .limit(1);
  if (!parent) throw new Error(`crawl_source ${input.parentCrawlSourceId} not found`);

  const typed = normalizeForLookup(input.pathPrefix);
  if (!typed) throw new Error(`invalid sub-scope URL: ${input.pathPrefix}`);

  // The parent must cover the prefix — equal or an ancestor path on the same
  // host. `compareScopes` ignores www, so `https://example.com/...` is accepted
  // for a parent crawled as `https://www.example.com`.
  const relationship = compareScopes(parent.url, input.pathPrefix);
  if (relationship !== "ancestor" && relationship !== "exact") {
    throw new Error(
      `sub-scope ${input.pathPrefix} is not covered by parent crawl ${parent.url} (${relationship})`,
    );
  }

  // Build the stored prefix from the PARENT's actual origin (scheme + host,
  // including any www) so it matches the host the parent indexes pages under.
  // Normalizing to a www-stripped origin would make backfill's LIKE and the
  // crawl fan-out's `isInSeedScope` (hostname equality) silently match nothing.
  let parentOrigin: string;
  try {
    parentOrigin = new URL(parent.url).origin;
  } catch {
    throw new Error(`parent crawl ${parent.id} has an invalid URL: ${parent.url}`);
  }
  const prefix = `${parentOrigin}${typed.pathname}`;

  const [target] = await db
    .select({ collectionId: collection.id, embeddingModelId: collection.embeddingModelId })
    .from(collection)
    .where(eq(collection.slug, targetCollectionSlug))
    .limit(1);
  if (!target) throw new Error(`collection ${targetCollectionSlug} not found`);

  // One (collection, parent) pair = one membership. A pre-existing link (whole
  // site or another prefix) is rejected rather than modeled around the PK.
  const [existingLink] = await db
    .select({ pathPrefix: collectionSource.pathPrefix })
    .from(collectionSource)
    .where(
      and(
        eq(collectionSource.collectionId, target.collectionId),
        eq(collectionSource.crawlSourceId, parent.id),
      ),
    )
    .limit(1);
  if (existingLink) {
    throw new Error(
      `collection ${targetCollectionSlug} is already linked to crawl ${parent.url}` +
        ` — edit that link instead of adding a second sub-scope`,
    );
  }

  await db.insert(collectionSource).values({
    collectionId: target.collectionId,
    crawlSourceId: parent.id,
    pathPrefix: prefix,
  });
  const targetDataSource = await ensureWebDataSourceForCollection({
    collectionId: target.collectionId,
    crawlSourceId: parent.id,
    name: prefix,
  });

  const backfilledPages = await backfillPagesForLink({
    crawlSourceId: parent.id,
    targetCollectionId: target.collectionId,
    targetEmbeddingModelId: target.embeddingModelId,
    targetDataSourceId: targetDataSource.id,
    prefix,
    deps,
  });

  await enqueueReconcileForCollections([target.collectionId]);

  return { collectionId: target.collectionId, pathPrefix: prefix, backfilledPages };
}

/**
 * Copy a crawl source's already-fetched pages into a target collection's
 * data_source, re-chunking + embedding for the target's model. Reused from the
 * DB — never re-fetched. When the target shares the source's embedding model
 * every chunk is a Tier-1 cache hit, so the backfill costs nothing.
 *
 * `prefix = null` backfills the whole crawl (a whole-site link); a non-null
 * `prefix` restricts to pages at or under it (a sub-scope link). A source
 * linked to several collections holds the same URL in each — dedup by URL.
 *
 * Backfill is what actually makes the pages searchable on link: the reconcile
 * worker only consolidates `source_document` rows that already carry the
 * target collectionId, and those rows are created here (otherwise only the
 * source's next crawl run would fan them out).
 */
async function backfillPagesForLink(args: {
  crawlSourceId: string;
  targetCollectionId: string;
  targetEmbeddingModelId: string;
  targetDataSourceId: string;
  /** null = whole site; otherwise pages at or under this origin+path prefix. */
  prefix: string | null;
  deps: SubScopeDeps;
}): Promise<number> {
  const { crawlSourceId, targetCollectionId, targetEmbeddingModelId, targetDataSourceId, prefix } =
    args;

  const [modelRow] = await db
    .select()
    .from(embeddingModel)
    .where(eq(embeddingModel.id, targetEmbeddingModelId))
    .limit(1);
  if (!modelRow) throw new Error(`embedding_model ${targetEmbeddingModelId} not found`);
  const [cred] = await db
    .select({ kind: providerCredential.kind })
    .from(providerCredential)
    .where(eq(providerCredential.id, modelRow.providerCredentialId))
    .limit(1);
  if (!cred) throw new Error(`provider_credential ${modelRow.providerCredentialId} not found`);

  const docs = await db
    .select({
      externalId: sourceDocument.externalId,
      title: sourceDocument.title,
      rawText: sourceDocument.rawText,
      contentHash: sourceDocument.contentHash,
      etag: sourceDocument.etag,
      lastModified: sourceDocument.lastModified,
      publishedAt: sourceDocument.publishedAt,
      modifiedAt: sourceDocument.modifiedAt,
      dateSources: sourceDocument.dateSources,
      metadata: sourceDocument.metadata,
    })
    .from(sourceDocument)
    .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
    .where(
      and(
        eq(dataSource.crawlSourceId, crawlSourceId),
        inArray(sourceDocument.kind, ["web_page", "e_service"]),
        ...(prefix === null
          ? []
          : [
              sql`(${sourceDocument.externalId} = ${prefix} OR ${sourceDocument.externalId} LIKE ${prefix + "/%"})`,
            ]),
      ),
    );

  const embedder = args.deps.embeddingModelFactory
    ? await args.deps.embeddingModelFactory(modelRow.providerCredentialId, modelRow.modelName)
    : await embedderForModelRow(modelRow);

  const seen = new Set<string>();
  let backfilledPages = 0;
  for (const doc of docs) {
    if (seen.has(doc.externalId)) continue;
    seen.add(doc.externalId);
    await embedAndPersistPage({
      page: {
        url: doc.externalId,
        title: doc.title,
        rawText: doc.rawText,
        contentHash: doc.contentHash,
        etag: doc.etag,
        lastModified: doc.lastModified,
        publishedAt: doc.publishedAt?.toISOString() ?? null,
        modifiedAt: doc.modifiedAt?.toISOString() ?? null,
        dateSources: doc.dateSources,
        metadata: doc.metadata ?? null,
      },
      target: {
        collectionId: targetCollectionId,
        dataSourceId: targetDataSourceId,
        model: modelRow,
        providerKind: cred.kind,
        embedder,
      },
      phase: "crawl-embed",
    });
    backfilledPages += 1;
  }
  return backfilledPages;
}

/**
 * Deployment-wide list of every CrawlSource for the top-level /sources view.
 * Joins each source's collections + a 30-day embedding cost rollup so the
 * index page can render "in N collections" and "cost (30d)" without N+1.
 */
export type CrawlSourceWithCollectionRefs = CrawlSourcePublic & {
  collections: { id: string; slug: string; name: string }[];
  tags: ResourceTagRow[];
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
  const tagsBySource = groupTagsByResourceId(
    await listResourceTags(
      "crawl_source",
      rows.map((row) => row.id),
    ),
  );

  return rows.map((row) => {
    const cost = costBySource.get(row.id);
    return {
      ...toPublic(row),
      collections: linksBySource.get(row.id) ?? [],
      tags: tagsBySource.get(row.id) ?? [],
      embedCost30d: cost?.total ?? 0,
      embedCostCurrency: cost?.currency ?? null,
    };
  });
}

/**
 * A crawl source as seen from a specific collection, carrying the link-level
 * `pathPrefix` (null = whole-site link; set = sub-scope) so the collection's
 * source list can show "scoped to …" instead of the bare root URL.
 */
export type CrawlSourceInCollection = CrawlSourcePublic & {
  pathPrefix: string | null;
};

export async function listCrawlSourcesForCollection(
  collectionSlug: string,
): Promise<CrawlSourceInCollection[]> {
  const c = await loadCollectionBySlug(collectionSlug);
  if (!c) return [];

  const rows = await db
    .select({ source: crawlSource, pathPrefix: collectionSource.pathPrefix })
    .from(collectionSource)
    .innerJoin(crawlSource, eq(crawlSource.id, collectionSource.crawlSourceId))
    .where(eq(collectionSource.collectionId, c.id));

  return rows.map((r) => ({ ...toPublic(r.source), pathPrefix: r.pathPrefix }));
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
  crawlType?: "crawl" | "sitemap" | "open_eplatform" | "feed" | "dcat";
  depth?: number;
  crawlScope?: "depth_limited" | "path_prefix";
  refreshIntervalMinutes?: number;
  /** False makes the source manual; true restores scheduled re-crawls. */
  autoRefresh?: boolean;
  /** undefined = don't touch; null = clear basic auth; object = replace. */
  httpAuth?: { user: string; password: string } | null;
  indexLinkedFiles?: boolean;
  indexLinkedDatasets?: boolean;
  excludeUrlPatterns?: string[];
  /** undefined = don't touch; null = reset to deployment default. */
  maxRequestsPerMinute?: number | null;
  /** undefined = don't touch; null = no enforced gap. */
  requestDelaySeconds?: number | null;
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

  // nextRefreshAt is widened to accept a SQL expression (the re-enable bump).
  const patch: Partial<Omit<typeof crawlSource.$inferInsert, "nextRefreshAt">> & {
    nextRefreshAt?: Date | SQL;
  } = {};
  if (input.url !== undefined) patch.url = input.url;
  if (input.crawlType !== undefined) patch.crawlType = input.crawlType;
  if (input.depth !== undefined) patch.depth = input.depth;
  if (input.crawlScope !== undefined) patch.crawlScope = input.crawlScope;
  if (input.refreshIntervalMinutes !== undefined) {
    patch.refreshIntervalMinutes = clampRefreshInterval(input.refreshIntervalMinutes);
  }
  if (input.autoRefresh !== undefined) {
    patch.autoRefresh = input.autoRefresh;
    // Re-enabling the schedule on a source whose nextRefreshAt drifted while
    // manual: pull it forward so the next sweep tick re-crawls it promptly
    // instead of waiting out a stale far-future timestamp.
    if (input.autoRefresh && existing.nextRefreshAt.getTime() > Date.now()) {
      patch.nextRefreshAt = sql`NOW() + (random() * interval '30 minutes')`;
    }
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
  if (input.indexLinkedFiles !== undefined) {
    patch.indexLinkedFiles = input.indexLinkedFiles;
  }
  if (input.indexLinkedDatasets !== undefined) {
    patch.indexLinkedDatasets = input.indexLinkedDatasets;
  }
  if (input.excludeUrlPatterns !== undefined) {
    patch.excludeUrlPatterns = normalizeExcludeUrlPatterns(input.excludeUrlPatterns);
  }
  if (input.maxRequestsPerMinute !== undefined) {
    patch.maxRequestsPerMinute = input.maxRequestsPerMinute;
  }
  if (input.requestDelaySeconds !== undefined) {
    patch.requestDelaySeconds = input.requestDelaySeconds;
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

  // Crawled dataset files (index_linked_datasets) hang off the web
  // data_source as uploaded_file rows — delete them explicitly BEFORE the
  // row goes, or the FK cascade drops the DB rows and orphans the S3 objects.
  const webSources = await db
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(
      and(
        eq(dataSource.collectionId, c.id),
        eq(dataSource.crawlSourceId, sourceId),
        eq(dataSource.kind, "web"),
      ),
    );
  for (const ws of webSources) {
    await deleteUploadedFilesForDataSource(ws.id);
  }

  await db
    .delete(dataSource)
    .where(
      and(
        eq(dataSource.collectionId, c.id),
        eq(dataSource.crawlSourceId, sourceId),
        eq(dataSource.kind, "web"),
      ),
    );

  const remaining = await db
    .select({ id: collectionSource.crawlSourceId })
    .from(collectionSource)
    .where(eq(collectionSource.crawlSourceId, sourceId));

  // The source's pages are no longer members of this collection — reconcile
  // drops their rows from its derived tables.
  await enqueueReconcileForCollections([c.id]);

  if (remaining.length === 0) {
    await db.delete(crawlSource).where(eq(crawlSource.id, sourceId));
    return { kind: "unlinked-and-deleted" };
  }
  return { kind: "unlinked", remainingLinkCount: remaining.length };
}

export type LinkExistingResult = {
  collectionId: string;
  /** True when the source was already a member — the call was a no-op. */
  alreadyLinked: boolean;
  /** Pages copied from the source's existing crawl into the collection. */
  backfilledPages: number;
};

/**
 * Link an existing crawl_source to a collection as a whole-site member
 * (`pathPrefix = null`), making whatever it has already indexed searchable in
 * that collection right away. The whole-site analogue of
 * `createSubScopeForCollection`: it inserts the `collection_source` + web
 * `data_source` rows and backfills the source's existing pages via
 * `backfillPagesForLink` (a Tier-1 cache hit when the collection shares the
 * source's embedding model; a re-embed otherwise — never a re-fetch), then
 * reconciles.
 *
 * Idempotent: a pre-existing link (whole-site or a prior sub-scope) is a no-op
 * that returns `alreadyLinked: true` and skips the backfill + reconcile.
 */
export async function linkExistingCrawlSourceToCollection(
  collectionSlug: string,
  crawlSourceId: string,
  deps: SubScopeDeps = {},
): Promise<LinkExistingResult> {
  const [source] = await db
    .select({ id: crawlSource.id, url: crawlSource.url })
    .from(crawlSource)
    .where(eq(crawlSource.id, crawlSourceId))
    .limit(1);
  if (!source) throw new Error(`crawl_source ${crawlSourceId} not found`);

  const [target] = await db
    .select({ collectionId: collection.id, embeddingModelId: collection.embeddingModelId })
    .from(collection)
    .where(eq(collection.slug, collectionSlug))
    .limit(1);
  if (!target) throw new Error(`collection ${collectionSlug} not found`);

  // One (collection, source) pair = one membership. A pre-existing link (whole
  // site or a sub-scope) is left untouched.
  const [existingLink] = await db
    .select({ crawlSourceId: collectionSource.crawlSourceId })
    .from(collectionSource)
    .where(
      and(
        eq(collectionSource.collectionId, target.collectionId),
        eq(collectionSource.crawlSourceId, source.id),
      ),
    )
    .limit(1);
  if (existingLink) {
    return { collectionId: target.collectionId, alreadyLinked: true, backfilledPages: 0 };
  }

  await db.insert(collectionSource).values({
    collectionId: target.collectionId,
    crawlSourceId: source.id,
    pathPrefix: null,
  });
  const targetDataSource = await ensureWebDataSourceForCollection({
    collectionId: target.collectionId,
    crawlSourceId: source.id,
    name: source.url,
  });

  const backfilledPages = await backfillPagesForLink({
    crawlSourceId: source.id,
    targetCollectionId: target.collectionId,
    targetEmbeddingModelId: target.embeddingModelId,
    targetDataSourceId: targetDataSource.id,
    prefix: null,
    deps,
  });

  await enqueueReconcileForCollections([target.collectionId]);

  return { collectionId: target.collectionId, alreadyLinked: false, backfilledPages };
}

/**
 * Delete a CrawlSource only when no Collection references it. Operators
 * unlink first by deleting the referencing Collection(s); this is
 * deliberate so a Collection delete never accidentally wipes content that
 * other Collections still rely on.
 *
 * On `deleted`, the source row goes plus source-owned documents and chunks
 * that cascade from it.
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
  if (deleted.length === 0) return { kind: "not-found" };
  return { kind: "deleted" };
}

export type DeleteCrawledPageResult =
  | { kind: "not-found" }
  | {
      kind: "deleted";
      deleted: number;
      collectionIds: string[];
      /** The exclude pattern appended to the source, or null when none was. */
      excludePatternAdded: string | null;
    };

/**
 * Delete one indexed page from a crawl source — the right-to-erasure path for
 * crawled content. Removes every `source_document` row for the URL across the
 * source's collections (chunks and derived vector rows cascade via FKs), then
 * reconciles each affected collection.
 *
 * With `excludeFromFutureCrawls` the page's pathname + search is appended to
 * the source's exclude patterns so the next crawl run does not re-ingest it.
 * Skipped for feed sources (the feed runner re-emits entries while they remain
 * in the feed), for external ids that aren't parseable URLs, and for patterns
 * exceeding the schema's per-pattern length cap.
 *
 * Linked file documents discovered from the page are separate rows with their
 * own external id — delete them with their own call.
 */
export async function deleteCrawledPage(
  crawlSourceId: string,
  externalId: string,
  opts: { excludeFromFutureCrawls: boolean },
): Promise<DeleteCrawledPageResult> {
  // One transaction: the delete and the exclude-pattern append land together
  // or not at all. FOR UPDATE on the source row serializes the pattern
  // read-merge-write against a concurrent settings edit (`updateCrawlSource`).
  const result = await db.transaction(async (tx): Promise<DeleteCrawledPageResult> => {
    const [source] = await tx
      .select({
        id: crawlSource.id,
        crawlType: crawlSource.crawlType,
        excludeUrlPatterns: crawlSource.excludeUrlPatterns,
      })
      .from(crawlSource)
      .where(eq(crawlSource.id, crawlSourceId))
      .limit(1)
      .for("update");
    if (!source) return { kind: "not-found" };

    const sourceDataSourceIds = tx
      .select({ id: dataSource.id })
      .from(dataSource)
      .where(eq(dataSource.crawlSourceId, crawlSourceId));
    const deleted = await tx
      .delete(sourceDocument)
      .where(
        and(
          inArray(sourceDocument.dataSourceId, sourceDataSourceIds),
          eq(sourceDocument.externalId, externalId),
        ),
      )
      .returning({ collectionId: sourceDocument.collectionId });
    if (deleted.length === 0) return { kind: "not-found" };

    let excludePatternAdded: string | null = null;
    if (opts.excludeFromFutureCrawls && source.crawlType !== "feed") {
      try {
        const parsed = new URL(externalId);
        const pattern = parsed.pathname + parsed.search;
        // The sanity check guards glob-metacharacter URLs: a pattern that does
        // not match its own URL would be silently useless, so don't store it.
        if (
          pattern.length <= EXCLUDE_URL_PATTERN_MAX_LENGTH &&
          isExcludedCrawlUrl(externalId, [pattern])
        ) {
          const merged = normalizeExcludeUrlPatterns([...source.excludeUrlPatterns, pattern]);
          if (merged.length !== source.excludeUrlPatterns.length) {
            await tx
              .update(crawlSource)
              .set({ excludeUrlPatterns: merged })
              .where(eq(crawlSource.id, source.id));
          }
          excludePatternAdded = pattern;
        }
      } catch {
        // externalId is not a parseable URL (e.g. a feed guid) — nothing to exclude.
      }
    }

    const collectionIds = [...new Set(deleted.map((d) => d.collectionId))];
    return { kind: "deleted", deleted: deleted.length, collectionIds, excludePatternAdded };
  });

  // Enqueue after commit so the reconcile worker never races an open transaction.
  if (result.kind === "deleted") {
    await enqueueReconcileForCollections(result.collectionIds);
  }
  return result;
}

/**
 * Top-level source lookup by id (not collection-scoped). Returns the
 * source plus the list of Collections it's linked to — the Source detail
 * page needs both for the back-link affordance and the "in N Collections"
 * badge.
 */
export type CrawlSourceCollectionLink = {
  id: string;
  slug: string;
  name: string;
  /** The per-(source, collection) `data_source` that owns this link's classification. */
  dataSourceId: string | null;
  authorityTier: AuthorityTier;
  sensitivity: SensitivityLevel;
};

export type CrawlSourceWithCollections = CrawlSourcePublic & {
  collections: CrawlSourceCollectionLink[];
};

export async function loadCrawlSource(id: string): Promise<CrawlSourceWithCollections | null> {
  const [row] = await db.select().from(crawlSource).where(eq(crawlSource.id, id)).limit(1);
  if (!row) return null;

  // Classification lives on the per-collection `data_source` (one per link), so
  // join it in. LEFT join: a link with no data_source row yet falls back to the
  // column defaults rather than dropping the collection from the list.
  const linkedRows = await db
    .select({
      id: collection.id,
      slug: collection.slug,
      name: collection.name,
      dataSourceId: dataSource.id,
      authorityTier: dataSource.authorityTier,
      sensitivity: dataSource.sensitivity,
    })
    .from(collectionSource)
    .innerJoin(collection, eq(collection.id, collectionSource.collectionId))
    .leftJoin(
      dataSource,
      and(eq(dataSource.crawlSourceId, id), eq(dataSource.collectionId, collection.id)),
    )
    .where(eq(collectionSource.crawlSourceId, id));

  return {
    ...toPublic(row),
    collections: linkedRows.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      dataSourceId: r.dataSourceId,
      authorityTier: r.authorityTier ?? DEFAULT_AUTHORITY_TIER,
      sensitivity: r.sensitivity ?? DEFAULT_SENSITIVITY,
    })),
  };
}

/**
 * Human title for a crawl source's header — the crawl source itself has no
 * name, so we borrow the title of its start page (`external_id == url`), or
 * the freshest indexed page as a fallback. Returns null when nothing is
 * indexed yet; the caller then humanizes the URL.
 */
export async function rootPageTitleForSource(
  sourceId: string,
  seedUrl: string,
): Promise<string | null> {
  // The indexed page's external_id may carry a trailing slash the stored seed
  // URL lacks (or vice versa) — match both, or the header falls back to an
  // arbitrary page's title.
  const seedVariants = [
    seedUrl,
    seedUrl.endsWith("/") ? seedUrl.slice(0, -1) : `${seedUrl}/`,
  ].filter(Boolean);
  const [seed] = await db
    .select({ title: sourceDocument.title })
    .from(sourceDocument)
    .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
    .where(
      and(eq(dataSource.crawlSourceId, sourceId), inArray(sourceDocument.externalId, seedVariants)),
    )
    .limit(1);
  if (seed?.title) return seed.title;
  const [fallback] = await db
    .select({ title: sourceDocument.title })
    .from(sourceDocument)
    .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
    .where(
      and(
        eq(dataSource.crawlSourceId, sourceId),
        inArray(sourceDocument.kind, ["web_page", "e_service", "feed_entry"]),
        sql`${sourceDocument.title} IS NOT NULL AND ${sourceDocument.title} <> ''`,
      ),
    )
    .orderBy(desc(sql`COALESCE(${sourceDocument.fetchedAt}, ${sourceDocument.updatedAt})`))
    .limit(1);
  return fallback?.title ?? null;
}

/**
 * Fetch the source's robots.txt now and persist a fresh snapshot to
 * `robots_state`, without running a crawl. Backs the manual "sync robots.txt"
 * button on the Source detail page. Returns null when the source doesn't
 * exist. The robots fetch is fail-open (see `loadRobotsPolicyForUrl`), so the
 * snapshot may record `fetched: false` with an error rather than throwing.
 */
export async function syncRobotsForSource(sourceId: string): Promise<RobotsSnapshot | null> {
  const [row] = await db
    .select({ id: crawlSource.id, url: crawlSource.url })
    .from(crawlSource)
    .where(eq(crawlSource.id, sourceId))
    .limit(1);
  if (!row) return null;
  const policy = await loadRobotsPolicyForUrl(row.url, undefined, crawlerRuntime());
  const snapshot = buildRobotsSnapshot(policy, row.url);
  await db.update(crawlSource).set({ robotsState: snapshot }).where(eq(crawlSource.id, sourceId));
  return snapshot;
}

/**
 * Pages currently indexed for a source. Used by the Source detail page's
 * "Indexed pages" table. Paginated — a healthy crawl can produce thousands.
 */
export async function listPagesForSource(
  sourceId: string,
  opts: { limit?: number; offset?: number; withLinkedFiles?: boolean; pii?: PiiFilter } = {},
): Promise<PageRow[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  const filters = pageListFilters(sourceId, opts.withLinkedFiles ?? false, opts.pii);
  const fetchedAtExpr = sql<Date>`COALESCE(${sourceDocument.fetchedAt}, ${sourceDocument.updatedAt})`;

  // A source linked to N collections holds one near-identical `source_document`
  // row per (URL × collection). DISTINCT ON (external_id) collapses those to a
  // single representative row — the most-recently-fetched copy — so the list
  // shows each URL once. The collections each URL belongs to are aggregated
  // separately by `collectionsForSourcePages`.
  const deduped = db
    .selectDistinctOn([sourceDocument.externalId], {
      id: sourceDocument.id,
      dataSourceId: sourceDocument.dataSourceId,
      collectionId: sourceDocument.collectionId,
      kind: sourceDocument.kind,
      externalId: sourceDocument.externalId,
      // Aliased so the subquery doesn't emit two columns both named
      // `external_id` (ambiguous when the outer query selects from it).
      url: sql<string>`${sourceDocument.externalId}`.as("url"),
      title: sourceDocument.title,
      uri: sourceDocument.uri,
      path: sourceDocument.path,
      pathText: sourceDocument.pathText,
      mimeType: sourceDocument.mimeType,
      rawText: sourceDocument.rawText,
      metadata: sourceDocument.metadata,
      contentHash: sourceDocument.contentHash,
      indexHash: sourceDocument.indexHash,
      status: sourceDocument.status,
      error: sourceDocument.error,
      embeddingModelId: sourceDocument.embeddingModelId,
      // Raw-SQL columns referenced from the outer query must carry an explicit
      // alias, hence `.as("fetchedAt")`.
      fetchedAt: fetchedAtExpr.mapWith(sourceDocument.fetchedAt).as("fetchedAt"),
      etag: sourceDocument.etag,
      lastModified: sourceDocument.lastModified,
      publishedAt: sourceDocument.publishedAt,
      modifiedAt: sourceDocument.modifiedAt,
      dateSources: sourceDocument.dateSources,
      lastSeenCrawlRunId: sourceDocument.lastSeenCrawlRunId,
      lastSeenAt: sourceDocument.lastSeenAt,
      createdAt: sourceDocument.createdAt,
      updatedAt: sourceDocument.updatedAt,
      indexedAt: sourceDocument.indexedAt,
      effectiveDate: sourceDocument.effectiveDate,
      authorityTier: sourceDocument.authorityTier,
      sensitivity: sourceDocument.sensitivity,
      piiCounts: sourceDocument.piiCounts,
      piiMatches: sourceDocument.piiMatches,
      piiScannedAt: sourceDocument.piiScannedAt,
      maskedText: sourceDocument.maskedText,
      piiMaskConfig: sourceDocument.piiMaskConfig,
    })
    .from(sourceDocument)
    .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
    .where(and(...filters))
    // DISTINCT ON requires the leftmost ORDER BY to be external_id; the
    // fetched-at tiebreak keeps the freshest row per URL.
    .orderBy(sourceDocument.externalId, desc(fetchedAtExpr))
    .as("deduped_pages");

  return db.select().from(deduped).orderBy(desc(deduped.fetchedAt)).limit(limit).offset(offset);
}

export async function countPagesForSource(
  sourceId: string,
  opts: { withLinkedFiles?: boolean; pii?: PiiFilter } = {},
): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`COUNT(DISTINCT ${sourceDocument.externalId})::int` })
    .from(sourceDocument)
    .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
    .where(and(...pageListFilters(sourceId, opts.withLinkedFiles ?? false, opts.pii)));
  return row?.count ?? 0;
}

/**
 * Maps each indexed URL (`external_id`) to the collections it belongs to. A
 * crawl source linked to several kunskapsytor holds the page once per
 * collection; this groups those rows so the indexed-pages table can show one
 * row per URL with a badge per collection. Scoped to the supplied `urls` (the
 * visible page batch) so it stays a small lookup.
 */
export async function collectionsForSourcePages(
  sourceId: string,
  urls: string[],
): Promise<Map<string, { slug: string; name: string }[]>> {
  const map = new Map<string, { slug: string; name: string }[]>();
  if (urls.length === 0) return map;
  const rows = await db
    .selectDistinct({
      externalId: sourceDocument.externalId,
      slug: collection.slug,
      name: collection.name,
    })
    .from(sourceDocument)
    .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
    .innerJoin(collection, eq(collection.id, sourceDocument.collectionId))
    .where(
      and(
        eq(dataSource.crawlSourceId, sourceId),
        inArray(sourceDocument.externalId, urls),
        inSourceDocumentKinds(["web_page", "e_service", "feed_entry"]),
      ),
    )
    .orderBy(collection.name);
  for (const r of rows) {
    const list = map.get(r.externalId) ?? [];
    list.push({ slug: r.slug, name: r.name });
    map.set(r.externalId, list);
  }
  return map;
}

function pageListFilters(sourceId: string, withLinkedFiles: boolean, pii?: PiiFilter) {
  const filters = [
    eq(dataSource.crawlSourceId, sourceId),
    inSourceDocumentKinds(["web_page", "e_service", "feed_entry"]),
  ];
  if (withLinkedFiles) {
    filters.push(sql`EXISTS (
      SELECT 1
      FROM source_document_relation rel
      JOIN source_document linked_document ON linked_document.id = rel.child_document_id
      WHERE rel.parent_document_id = ${sourceDocument.id}
        AND rel.relation_type = 'attachment'
        AND linked_document.kind = 'file'
    )`);
  }
  if (pii) {
    filters.push(piiFlaggedSql(pii === "any" ? undefined : pii));
  }
  return filters;
}

function inSourceDocumentKinds(kinds: Array<"web_page" | "e_service" | "file" | "feed_entry">) {
  return inArray(sourceDocument.kind, kinds);
}

export type LinkedFileSummary = {
  id: string;
  url: string;
  title: string | null;
  mimeType: string;
  fetchedAt: Date;
};

export async function linkedFilesForSource(
  sourceId: string,
): Promise<Map<string, LinkedFileSummary[]>> {
  const rows = await db
    .select({
      id: sourceDocument.id,
      url: sourceDocument.externalId,
      title: sourceDocument.title,
      mimeType: sourceDocument.mimeType,
      fetchedAt:
        sql<Date>`COALESCE(${sourceDocument.fetchedAt}, ${sourceDocument.updatedAt})`.mapWith(
          sourceDocument.fetchedAt,
        ),
      linkedFromUrl: sql<string | null>`${sourceDocument.metadata}->>'linkedFromUrl'`,
    })
    .from(sourceDocument)
    .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
    .where(and(eq(dataSource.crawlSourceId, sourceId), eq(sourceDocument.kind, "file")))
    .orderBy(sourceDocument.title);
  const map = new Map<string, LinkedFileSummary[]>();
  for (const r of rows) {
    if (!r.linkedFromUrl) continue;
    const list = map.get(r.linkedFromUrl) ?? [];
    list.push({
      id: r.id,
      url: r.url,
      title: r.title,
      mimeType: r.mimeType,
      fetchedAt: coerceDate(r.fetchedAt),
    });
    map.set(r.linkedFromUrl, list);
  }
  return map;
}

export type SourceStats = {
  /** Unique indexed URLs — `COUNT(DISTINCT external_id)`, deduped across collections. */
  totalPagesIndexed: number;
  /**
   * Raw `source_document` row count for this source. A source linked to N
   * collections holds one row per (URL × collection), so this is
   * `totalPagesIndexed × (collections holding the page)`. Surfaced as the
   * "N kopplingar över M ytor" subtext, never as the headline.
   */
  pageLinkages: number;
  /** Total URLs in the sitemap (from `sitemap_state.urlCount`). Null when no sitemap has been loaded yet. */
  sitemapUrlCount: number | null;
  /**
   * Sitemap health snapshot — null when no load has run, otherwise carries
   * the last successful fetch timestamp and any error. The Source detail
   * UI badges this so operators see "sitemap load failed at X" without
   * having to dig into a run.
   */
  sitemapHealth: {
    lastSuccessAt: string | null;
    lastError: { at: string; location: string; message: string } | null;
    subSitemapCount: number;
  } | null;
  /**
   * Per-disposition breakdown of the last sitemap load. Used by the
   * source-detail UI's "Sitemap breakdown" card. Null when no sitemap
   * has been loaded, or when the load predates this field.
   */
  sitemapDisposition: {
    total: number;
    html: number;
    outOfScope: number;
    /** Sum of values in `nonHtmlByExt` — saves the UI a reduce(). */
    nonHtml: number;
    /** `.jpg` → 841 etc. Includes the leading dot. */
    nonHtmlByExt: Record<string, number>;
  } | null;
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
  const [[pageCountRow], [sourceRow]] = await Promise.all([
    db
      .select({
        unique: sql<number>`COUNT(DISTINCT ${sourceDocument.externalId})::int`,
        linkages: sql<number>`COUNT(*)::int`,
      })
      .from(sourceDocument)
      .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
      .where(
        and(
          eq(dataSource.crawlSourceId, sourceId),
          inArray(sourceDocument.kind, ["web_page", "e_service", "feed_entry"]),
        ),
      ),
    db
      .select({ sitemapState: crawlSource.sitemapState })
      .from(crawlSource)
      .where(eq(crawlSource.id, sourceId))
      .limit(1),
  ]);
  const totalPagesIndexed = pageCountRow?.unique ?? 0;
  const pageLinkages = pageCountRow?.linkages ?? 0;
  const sitemapState = sourceRow?.sitemapState ?? null;
  const sitemapHealth = sitemapState
    ? {
        lastSuccessAt: sitemapState.lastSuccessAt,
        lastError: sitemapState.lastError,
        subSitemapCount: Object.keys(sitemapState.subStates).length,
      }
    : null;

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

  const disposition = sitemapState?.disposition ?? null;
  const sitemapDisposition = disposition
    ? {
        total: sitemapState!.urlCount,
        html: disposition.html,
        outOfScope: disposition.outOfScope,
        nonHtml: Object.values(disposition.nonHtmlByExt).reduce((a, b) => a + b, 0),
        nonHtmlByExt: disposition.nonHtmlByExt,
      }
    : null;

  return {
    totalPagesIndexed,
    pageLinkages,
    sitemapUrlCount: sitemapState?.urlCount ?? null,
    sitemapHealth,
    sitemapDisposition,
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
  hasEmbeddings: boolean;
};

/**
 * Embedding models related to this source: models that have produced
 * vectors for its chunks AND models linked via collections (pending
 * first run). The `hasEmbeddings` flag distinguishes the two.
 */
export async function listEmbeddingModelsForSource(
  sourceId: string,
): Promise<SourceEmbeddingModel[]> {
  // Models with chunks for this source
  const embeddedRows = await db.execute<{ embedding_model_id: string }>(sql`
    SELECT DISTINCT c.embedding_model_id::text AS embedding_model_id
    FROM chunk c
    JOIN source_document sd ON sd.id = c.source_document_id
    JOIN data_source ds ON ds.id = sd.data_source_id
    WHERE ds.crawl_source_id = ${sourceId}
  `);
  const embeddedIds = new Set(embeddedRows.map((r) => r.embedding_model_id));

  // Models linked via collections (may not have chunks yet)
  const linkedRows = await db.execute<{ embedding_model_id: string }>(sql`
    SELECT DISTINCT c.embedding_model_id::text AS embedding_model_id
    FROM collection_source cs
    JOIN collection c ON c.id = cs.collection_id
    WHERE cs.crawl_source_id = ${sourceId}
      AND c.embedding_model_id IS NOT NULL
  `);
  const linkedIds = new Set(linkedRows.map((r) => r.embedding_model_id));

  const relevantIds = new Set([...embeddedIds, ...linkedIds]);
  if (relevantIds.size === 0) return [];

  const models = await db
    .select({
      id: embeddingModel.id,
      name: embeddingModel.name,
      modelName: embeddingModel.modelName,
      dim: embeddingModel.dim,
    })
    .from(embeddingModel);

  return models
    .filter((m) => relevantIds.has(m.id))
    .map((m) => ({ ...m, hasEmbeddings: embeddedIds.has(m.id) }));
}

/**
 * For a set of source IDs, return which ones have at least one embedding
 * for the given model. Used by the collection page to flag sources that
 * haven't been embedded yet with the collection's model.
 */
export async function sourceIdsWithEmbeddings(
  sourceIds: string[],
  modelId: string,
): Promise<Set<string>> {
  if (sourceIds.length === 0) return new Set();
  const rows = await db.execute<{ source_id: string }>(sql`
    SELECT DISTINCT ds.crawl_source_id::text AS source_id
    FROM chunk c
    JOIN source_document sd ON sd.id = c.source_document_id
    JOIN data_source ds ON ds.id = sd.data_source_id
    WHERE c.embedding_model_id = ${modelId}
      AND ds.crawl_source_id IN ${sql`(${sql.join(
        sourceIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`}
  `);
  return new Set(rows.map((r) => r.source_id));
}

export async function pauseSource(id: string): Promise<CrawlSourcePublic | null> {
  const [updated] = await db
    .update(crawlSource)
    .set({ paused: true })
    .where(eq(crawlSource.id, id))
    .returning();
  return updated ? toPublic(updated) : null;
}

export async function resumeSource(id: string): Promise<CrawlSourcePublic | null> {
  const [updated] = await db
    .update(crawlSource)
    .set({ paused: false })
    .where(eq(crawlSource.id, id))
    .returning();
  return updated ? toPublic(updated) : null;
}
