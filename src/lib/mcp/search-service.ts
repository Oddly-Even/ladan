/**
 * kNN search service. Two entry points, by design — not by accident:
 *
 *  - `searchKnowledge` (product surface). What the `search_knowledge` MCP
 *    tool returns to an LLM: text + a citation (`source_url`, `title`,
 *    plus `pageRange` / `section` when the chunk came from a paginated
 *    upload). Unions source-document and uploaded-file chunks so a single
 *    Collection can mix crawled pages with uploaded documents. Result
 *    shape is intentionally minimal — "give me a quote I can show".
 *
 *  - `kNNOverCollections` (escape hatch for structured-projection tools).
 *    Crawl-document only, and it exposes the joined `source_document.metadata`
 *    jsonb in each row so the caller can project a domain-specific response shape.
 *    Used today by `search_eservices`, which turns each hit into an
 *    `EserviceHit` (name, category, requires_login, …) from
 *    `source_document.metadata.provider === "open_eplatform"`.
 *
 *  Why two functions instead of `searchKnowledge({ includePageMetadata })`?
 *  Because crawler metadata only exists on source-document chunks — adding a
 *  `pageMetadata` column to the universal `SearchHit` would forever be
 *  `null` for the uploaded-file half of the union, which is a misleading
 *  asymmetry on a type whose whole job is "any chunk, any source". The
 *  page-only variant keeps the universal `SearchHit` clean and gives
 *  structured-projection tools an honest, narrow API.
 *
 * Both read from the Tier-2 derived tables (`src/lib/db/chunk-embedding-tables.ts`):
 * one HNSW-indexed table per `(collection, model, dim, page-type)`. A kNN hits
 * exactly the tables for the requested (collection × type), UNION ALL'd — so
 * collection / model / type scope is the table identity, NOT a runtime join or
 * `embedding_model_id` filter. The legacy per-dim `chunk_embedding_{dim}`
 * tables are gone.
 *
 * Read-path invariants (apply to both functions):
 *   1. Collection + type scope is encoded in which derived table is queried;
 *      a table only contains chunks of that type owned by that collection.
 *   2. Multi-collection / multi-table: the targets are grouped by embedding
 *      model; the query is embedded once per model and each group's tables
 *      are kNN'd with that group's vector. Within a group (same `(modelKey,
 *      dim)` ⇒ same vector space) raw cosine scores merge directly; across
 *      groups the per-group ranked lists are fused with rank-based RRF —
 *      raw cosine is NEVER compared across models.
 *   3. Explicit `uploadedFileIds` with no collection (file-workbench session
 *      QA) have no derived table; they kNN directly over the Tier-1 cache,
 *      each file searched in its own model's group.
 */
import { eq, inArray, sql, type SQL } from "drizzle-orm";
import { embed } from "ai";
import { db } from "@/lib/db/client";
import { uuidArrayLiteral } from "@/lib/db/uuid-array";
import { collection, embeddingModel, providerCredential } from "@/lib/db/schema";
import {
  derivedTableName,
  cosineKnnDistance,
  filterExistingTables,
  PAGE_TYPES,
  type PageType,
} from "@/lib/db/chunk-embedding-tables";
import { embedderForModelRow, type EmbedderModelRef } from "@/lib/providers/resilient-embedder";
import {
  AUTHORITY_TIERS,
  DEFAULT_AUTHORITY_TIER,
  tierRank,
  type AuthorityTier,
} from "@/lib/authority/tiers";
import { ladderRankFilter } from "@/lib/lattice/sql";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import { assertCostCapAllows } from "@/lib/usage/cost-caps";
import { rowToEmbeddingPricing } from "@/lib/usage/pricing";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { llmTelemetry } from "@/lib/usage/telemetry";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import { withSpan } from "@/lib/otel";
import type { ProviderKind } from "@/lib/providers/types";
import type { ModelPricing, UsageAttribution } from "@/lib/usage/types";
import { normalizePath, pathPrefixLike } from "@/lib/data-sources/documents";
import { tagKeyArrayLiteral } from "@/lib/document-tags";
import { mimeTypesForFormats, type FormatFamily } from "@/lib/mcp/format-families";

export type SearchHit = {
  text: string;
  /**
   * Ladan-internal URL used by the operator UI and the QA graph.
   * Crawl-page hits: the page URL. File hits: `/api/collections/{slug}/files/{id}/download`.
   * NOT the MCP citation URI — that's constructed by the tool builder (see
   * `tools/search-knowledge.ts`) using `ladan://` scheme.
   */
  source_url: string;
  title: string | null;
  score: number;
  /** PDF page or page range ("5" or "5-7") — set when the chunk comes from an uploaded file with paginated structure. */
  pageRange?: string | null;
  /** Heading path ("Intro > Background") — set for DOCX file chunks. */
  section?: string | null;
  /** Discriminates downstream URI construction + citation rendering. */
  sourceType: "file" | "crawl-page" | "crawl-file" | "document";
  /** Owning entity id: `crawl_source.id`, `uploaded_file.id`, or `source_document.id`. */
  sourceId: string;
  /** `chunk.id` — stable across re-embedding for the same content. */
  chunkId: string;
  /** `source_document.id` for crawl-document hits, null for uploaded-file hits. */
  sourceDocumentId: string | null;
  /** `text/html` for crawl-page hits, `uploaded_file.mime_type` for file hits. */
  mimeType: string;
  /** `source_document.fetched_at` for crawl-page hits as an ISO-8601 string, null for file hits. The raw `sql.execute` path returns timestamptz columns as strings. */
  crawledAt: string | null;
  /**
   * `source_document.published_at` / `modified_at` — kravla-normalized content
   * dates resolved at crawl time (JSON-LD, `article:*` meta, dcterms, `<time>`,
   * sitemap lastmod / feed dates). Null for session-file hits or when the page
   * carried no date signal. NOT used for ranking — purely surfaced to MCP
   * clients so the LLM can cite "as of <date>" instead of guessing from
   * `crawledAt`.
   */
  publishedAt: string | null;
  modifiedAt: string | null;
  /**
   * `source_document.effective_date` as an ISO-8601 string — the single
   * sortable/filterable content date (`modified_at`, then `published_at`, then
   * write time). Drives the `sort: "recency"` reorder and the
   * `dateFrom`/`dateTo` filter. Null for session-file hits (Tier-1 cache rows
   * have no source document).
   */
  effectiveDate: string | null;
  /**
   * `source_document.authority_tier` — the provenance/integrity tier of this
   * hit (see `src/lib/authority/tiers.ts`). `draft` for session-file hits
   * (Tier-1 cache rows have no source document). Surfaced in citations and the
   * provenance envelope; never used for ranking.
   */
  authorityTier: AuthorityTier;
  /** `collection.slug` for file hits (used to build the citation URI), null for crawl-page hits. */
  collectionSlug: string | null;
  /** Page URL where a crawled file was discovered. Set for crawl-file hits only. */
  linkedFromUrl?: string | null;
  /** Title of the page where a crawled file was discovered. Set for crawl-file hits only. */
  linkedFromTitle?: string | null;
  /** True when the hit's text was expanded from the full source document text. */
  expanded?: boolean;
  /** Number of individual chunks that matched this page (set when expanded). */
  matchedChunks?: number;
  /**
   * `source_document.path` — the document's ancestor folder chain (root-first)
   * for hierarchical push sources. Null for documents with no folder path
   * (crawl pages, uploaded files). NOT used for ranking — surfaced so the
   * citation can read "in HR / Benefits" and clients can group by folder.
   */
  folderPath?: string[] | null;
};

/**
 * One row from `kNNOverCollections` — exposes the joined source-document metadata so
 * domain-specific tools can project richer responses. `page_metadata` is
 * `null` for generic crawls; `search_knowledge` callers ignore it.
 */
export type RawSearchHit = {
  text: string;
  source_url: string;
  title: string | null;
  /** Provenance/integrity tier of the owning document (see `src/lib/authority/tiers.ts`). */
  authority_tier: AuthorityTier;
  page_metadata: Record<string, unknown> | null;
  score: number;
};

export type SearchDeps = {
  /** Inject a deterministic embedder in tests. Defaults to the real AI SDK factory. */
  embedQuery?: (collectionId: string, query: string) => Promise<number[]>;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SearchKnowledgeOptions = {
  /**
   * Collections to search over. May be empty when `uploadedFileIds` is set —
   * file-workbench QA searches uploaded files directly (no pinned Collections).
   */
  collectionIds: string[];
  /**
   * Direct file references (file-workbench QA). When set, these files are
   * searched IN ADDITION to anything in `collectionIds`. Files passed by id
   * bypass the Collection-scope check (the file row's own
   * `mcp_server_id`/`mcp_session_id` scoping is enforced upstream by
   * `assertSessionOwnsFiles`).
   */
  uploadedFileIds?: string[];
  query: string;
  topK: number;
  /**
   * Restrict the search to these page types (which Tier-2 derived tables to
   * query). Omit to search every type present in the collection(s).
   */
  types?: PageType[];
  /**
   * Minimum provenance/integrity tier (the Biba "no read down" floor — see
   * `src/lib/authority/tiers.ts`). Only documents whose `authority_tier` is at
   * or above this tier are returned; untiered rows coalesce to `unverified`.
   * Session-file hits carry no tier and are excluded when a floor is set. Omit
   * for no floor.
   */
  authorityFloor?: AuthorityTier;
  /**
   * ISO-8601 inclusive bounds on `source_document.effective_date`. Filters
   * collection content (crawled pages, crawled files, manual uploads);
   * session-file hits carry no content date and are excluded when either bound
   * is set. Omit both to search every date.
   */
  dateFrom?: string;
  dateTo?: string;
  /**
   * Ordering of the retrieved candidates. `relevance` (default) keeps the
   * dense/fused rank; `recency` reorders the survivors by `effective_date`
   * descending (most recent first) before trimming to `topK` — relevance still
   * gates *what* is retrieved, recency reorders it.
   */
  sort?: "relevance" | "recency";
  /**
   * Restrict results to documents under this folder subtree (ancestor chain,
   * root-first), e.g. `["Shared Documents","HR"]` returns everything in HR and
   * below. Matches against `source_document.path_text`; documents with no
   * folder path (crawl pages, uploaded files) never match, so a path-scoped
   * query is implicitly push-document only. Empty/omitted = no scope.
   */
  pathPrefix?: string[];
  /**
   * Caller-supplied content-tag filter (ANY-of, controlled-vocabulary keys). A
   * document matches when IT (`source_document_tag`) or its OWNING SOURCE
   * (`resource_tag` on `data_source`/`crawl_source`, scope `content`) carries
   * one of the keys — so source-level tagging works before any per-document
   * tags exist. Session-file hits carry no tags and are excluded when set.
   */
  tags?: string[];
  /**
   * Operator-pinned tag slice from the grant's knowledge axis / endpoint
   * config. Compiled as a SECOND independent ANY-of predicate, so a caller can
   * only narrow within the ceiling, never widen past it. Same match semantics
   * as `tags`.
   */
  tagCeiling?: string[];
  /**
   * Restrict to document-format families (`pdf`, `word`, …) — mapped to the
   * concrete `source_document.mime_type` values server-side.
   */
  formats?: FormatFamily[];
  /**
   * Key/value filter over `source_document.metadata` (push-payload / crawler
   * metadata). ALL pairs must match — compiled to one indexed jsonb `@>`
   * containment probe. Documents with no metadata never match.
   */
  metadata?: Record<string, string | number | boolean>;
  /**
   * Collapse crawl-document hits to their full source page (the `broad`
   * strategy). Default `true` — the long-standing behavior. Set `false`
   * (the `precise` strategy) to return chunk-level snippets without page
   * expansion. File / uploaded-file hits are never expanded either way.
   */
  expand?: boolean;
  /**
   * Required when `collectionIds` is empty. The embedding models are
   * otherwise derived per collection / file row; this field, when supplied,
   * must match one of the derived models — caught as defense in depth.
   */
  embeddingModelId?: string;
  /**
   * Per-call cost-attribution context. Only consumed when the default
   * embed path runs (i.e. when `deps.embedQuery` is NOT injected). The
   * recorder writes a `usage_event` row with phase='search-embed'.
   *
   * Callers that already record usage upstream (the qa graph's embedQuery
   * node) inject `deps.embedQuery` and may omit `attribution` — duplicate
   * recording is avoided by gating on the embedQuery dependency.
   */
  attribution?: Omit<UsageAttribution, "phase">;
};

export async function searchKnowledge(
  options: SearchKnowledgeOptions,
  deps: SearchDeps = {},
): Promise<SearchHit[]> {
  const { collectionIds, uploadedFileIds = [], query, topK } = options;
  if (collectionIds.length === 0 && uploadedFileIds.length === 0) {
    throw new Error("searchKnowledge requires at least one collectionId or uploadedFileId");
  }

  // Resolve the embedding model(s). Targets are grouped by model:
  //   - each collection pins a model (`collection.embedding_model_id`);
  //   - each uploaded file pins its own (`uploaded_file.embedding_model_id`).
  // The query is embedded once per group below; collections and files on the
  // same model share one group (and one embed call).
  type GroupMeta = {
    embeddingModelId: string;
    modelName: string;
    providerCredentialId: string;
    standbyProviderCredentialId: string | null;
    standbyModelName: string | null;
    dim: number;
    modelKey: number;
    queryPrefix: string | null;
    passagePrefix: string;
    providerKind: ProviderKind;
    pricing: ModelPricing;
  };
  type ModelGroup = {
    meta: GroupMeta;
    collectionIds: string[];
    uploadedFileIds: string[];
    /** First collection of the group — handed to deps.embedQuery in tests. */
    probeCollectionId: string | null;
    /** pgvector literal of the group's query embedding (filled below). */
    literal: string;
  };
  const groups = new Map<string, ModelGroup>();
  const groupFor = (meta: GroupMeta): ModelGroup => {
    const existing = groups.get(meta.embeddingModelId);
    if (existing) return existing;
    const fresh: ModelGroup = {
      meta,
      collectionIds: [],
      uploadedFileIds: [],
      probeCollectionId: null,
      literal: "",
    };
    groups.set(meta.embeddingModelId, fresh);
    return fresh;
  };

  if (collectionIds.length === 0 && !options.embeddingModelId) {
    throw new Error(
      "searchKnowledge with only uploadedFileIds requires an explicit embeddingModelId",
    );
  }

  if (collectionIds.length > 0) {
    const rows = await db
      .select({
        collectionId: collection.id,
        embeddingModelId: collection.embeddingModelId,
        modelName: embeddingModel.modelName,
        providerCredentialId: embeddingModel.providerCredentialId,
        standbyProviderCredentialId: embeddingModel.standbyProviderCredentialId,
        standbyModelName: embeddingModel.standbyModelName,
        dim: embeddingModel.dim,
        modelKey: embeddingModel.seq,
        queryPrefix: embeddingModel.queryPrefix,
        passagePrefix: embeddingModel.passagePrefix,
        pricingCurrency: embeddingModel.pricingCurrency,
        inputPricePerMillion: embeddingModel.inputPricePerMillion,
        providerKind: providerCredential.kind,
      })
      .from(collection)
      .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
      .innerJoin(providerCredential, eq(providerCredential.id, embeddingModel.providerCredentialId))
      .where(inArray(collection.id, collectionIds));

    if (rows.length !== collectionIds.length) {
      const found = new Set(rows.map((r) => r.collectionId));
      const missing = collectionIds.filter((id) => !found.has(id));
      throw new Error(`collection(s) not found: ${missing.join(", ")}`);
    }

    for (const r of rows) {
      const group = groupFor({
        embeddingModelId: r.embeddingModelId,
        modelName: r.modelName,
        providerCredentialId: r.providerCredentialId,
        standbyProviderCredentialId: r.standbyProviderCredentialId,
        standbyModelName: r.standbyModelName,
        dim: r.dim,
        modelKey: r.modelKey,
        queryPrefix: r.queryPrefix,
        passagePrefix: r.passagePrefix,
        providerKind: r.providerKind,
        pricing: rowToEmbeddingPricing(r),
      });
      group.collectionIds.push(r.collectionId);
      group.probeCollectionId ??= r.collectionId;
    }
  }

  if (uploadedFileIds.length > 0) {
    const fileRows = await db
      .select({
        fileId: sql<string>`uploaded_file.id`,
        embeddingModelId: sql<string>`uploaded_file.embedding_model_id`,
        modelName: embeddingModel.modelName,
        providerCredentialId: embeddingModel.providerCredentialId,
        standbyProviderCredentialId: embeddingModel.standbyProviderCredentialId,
        standbyModelName: embeddingModel.standbyModelName,
        dim: embeddingModel.dim,
        modelKey: embeddingModel.seq,
        queryPrefix: embeddingModel.queryPrefix,
        passagePrefix: embeddingModel.passagePrefix,
        pricingCurrency: embeddingModel.pricingCurrency,
        inputPricePerMillion: embeddingModel.inputPricePerMillion,
        providerKind: providerCredential.kind,
      })
      .from(sql`uploaded_file`)
      .innerJoin(embeddingModel, sql`uploaded_file.embedding_model_id = ${embeddingModel.id}`)
      .innerJoin(providerCredential, eq(providerCredential.id, embeddingModel.providerCredentialId))
      .where(sql`uploaded_file.id = ANY(${sql.raw(idArrayLiteralFor(uploadedFileIds))})`);
    if (collectionIds.length === 0 && fileRows.length === 0) {
      throw new Error(`uploaded_file(s) not found: ${uploadedFileIds.join(", ")}`);
    }
    for (const f of fileRows) {
      const group = groupFor({
        embeddingModelId: f.embeddingModelId,
        modelName: f.modelName,
        providerCredentialId: f.providerCredentialId,
        standbyProviderCredentialId: f.standbyProviderCredentialId,
        standbyModelName: f.standbyModelName,
        dim: f.dim,
        modelKey: f.modelKey,
        queryPrefix: f.queryPrefix,
        passagePrefix: f.passagePrefix,
        providerKind: f.providerKind,
        pricing: rowToEmbeddingPricing(f),
      });
      group.uploadedFileIds.push(f.fileId);
    }
  }

  // If an explicit embeddingModelId is provided, assert it is among the
  // derived models — protects against an upstream params bug.
  if (options.embeddingModelId && !groups.has(options.embeddingModelId)) {
    throw new Error(
      `embeddingModelId ${options.embeddingModelId} does not match any derived embedding model`,
    );
  }

  // Embed the query once per model group, applying that model's query prefix.
  const groupList = [...groups.values()];
  for (const group of groupList) {
    const m = group.meta;
    const prefixedQuery = m.queryPrefix ? `${m.queryPrefix}${query}` : query;
    let queryVec: number[];
    if (deps.embedQuery) {
      // Test path / upstream-recorded path. Skip usage recording here — the
      // caller is responsible.
      queryVec = await deps.embedQuery(group.probeCollectionId ?? "(files-only)", prefixedQuery);
    } else {
      queryVec = await withLlmSpan("search-embed", async () => {
        const embedResult = await defaultEmbedQuery(
          {
            id: m.embeddingModelId,
            modelName: m.modelName,
            providerCredentialId: m.providerCredentialId,
            standbyProviderCredentialId: m.standbyProviderCredentialId,
            standbyModelName: m.standbyModelName,
          },
          prefixedQuery,
          options.attribution,
        );
        await recordLlmUsage({
          kind: "embed",
          provider: m.providerKind,
          modelKind: "embedding",
          modelId: m.embeddingModelId,
          modelName: m.modelName,
          pricing: m.pricing,
          tokens: { inputTokens: embedResult.inputTokens },
          latencyMs: embedResult.latencyMs,
          attribution: { ...(options.attribution ?? {}), phase: "search-embed" },
        });
        return embedResult.embedding;
      });
    }
    if (queryVec.length !== m.dim) {
      throw new Error(`query vector dim ${queryVec.length} != embedding model dim ${m.dim}`);
    }
    group.literal = "[" + queryVec.join(",") + "]";
  }
  // Validate UUID inputs before string interpolation (defense in depth — the
  // upstream Zod schemas already check uuid()).
  for (const id of collectionIds) {
    if (!UUID_RE.test(id)) throw new Error(`malformed collectionId: ${id}`);
  }
  for (const id of uploadedFileIds) {
    if (!UUID_RE.test(id)) throw new Error(`malformed uploadedFileId: ${id}`);
  }

  // Over-fetch chunk-level hits; `expandPageHits` collapses to one row per
  // page and trims to topK. No per-page SQL collapse needed.
  const innerLimit = topK * 4;

  // Date-range predicate on `source_document.effective_date`, shared by every
  // per-table SELECT (they all alias source_document as `sd`). Empty when no
  // bound is set, so nothing is filtered. Threaded like `keywordFilter`.
  const dateFilter = effectiveDateFilter(options.dateFrom, options.dateTo);
  // Folder-subtree predicate on `sd.path_text`, concatenated with the date
  // predicate into one fragment the per-table SELECTs splice after their WHERE.
  const pathFilter = pathPrefixFilter(options.pathPrefix);
  // Authority floor (Biba "no read down") on `sd.authority_tier`, concatenated
  // into the same fragment. Untiered rows coalesce to the default tier.
  const authorityFilter = authorityFloorFilter(options.authorityFloor);
  // Content-tag predicates: the caller's ANY-of set and the operator ceiling
  // compile independently, so their conjunction is "within the ceiling AND
  // matching the caller's narrowing" — a caller can never widen past the pin.
  const tagFilter = sql`${tagsFilter(options.tagCeiling)}${tagsFilter(options.tags)}`;
  // Format-family (`sd.mime_type`) and jsonb-metadata containment predicates.
  const formatFilter = formatsFilter(options.formats);
  const metaFilter = metadataFilter(options.metadata);
  const sdFilter = sql`${dateFilter}${pathFilter}${authorityFilter}${tagFilter}${formatFilter}${metaFilter}`;
  const sort = options.sort ?? "relevance";

  // Resolve which Tier-2 derived tables exist for (collection × type), keeping
  // only those that physically exist. Collection / model / type scope is
  // encoded in the table identity, so each per-table query needs no membership
  // join and no embedding_model_id filter. Tables carry their model group so
  // the dense pass kNNs each with its group's query vector; the same table
  // list is reused for the keyword pass (hybrid `precise` mode).
  const requestedTypes = options.types ?? PAGE_TYPES;
  const candidates: { name: string; collectionId: string; type: PageType; group: ModelGroup }[] =
    [];
  for (const group of groupList) {
    for (const collectionId of group.collectionIds) {
      for (const type of requestedTypes) {
        const name = derivedTableName({
          collectionId,
          modelKey: group.meta.modelKey,
          dim: group.meta.dim,
          type,
        });
        candidates.push({ name, collectionId, type, group });
      }
    }
  }
  const existing = await filterExistingTables(candidates.map((c) => c.name));
  const derivedTables = candidates.filter((c) => existing.has(c.name));

  const tablePart = (
    { name, collectionId, type, group }: (typeof derivedTables)[number],
    ranking: Ranking,
  ): SQL =>
    type === "file"
      ? fileTableSelect(name, collectionId, ranking, innerLimit, sdFilter, group.meta.dim)
      : type === "document" || type === "curated"
        ? documentTableSelect(name, collectionId, ranking, innerLimit, sdFilter, group.meta.dim)
        : pageTableSelect(name, collectionId, ranking, innerLimit, sdFilter, group.meta.dim);

  const runUnion = async (parts: SQL[]): Promise<SearchRow[]> => {
    if (parts.length === 0) return [];
    const unioned = sql.join(parts, sql` UNION ALL `);
    const hits = await db.execute(sql`
      SELECT * FROM (${unioned}) AS u
      ORDER BY score DESC
      LIMIT ${innerLimit}
    `);
    return hits as unknown as SearchRow[];
  };

  // Dense pass — one union PER MODEL GROUP: cosine scores are comparable only
  // within a vector space, so each group's tables are kNN'd with that group's
  // query vector and ranked among themselves. Cross-group merging happens by
  // rank (RRF) below. Each group's union also carries the Tier-1 cache path
  // for its explicit uploaded files that have no derived table (file-workbench
  // QA over session/host files); cache-file hits ride along in the dense pass
  // only — the keyword pass is derived-table scoped.
  //
  // Session/host cache files have no source_document and thus no
  // effective_date or path; a date or folder filter is a source-document query
  // that can't apply to them, so drop them from the union when either is set.
  const dateFilterActive = !!(options.dateFrom || options.dateTo);
  const pathFilterActive = normalizePath(options.pathPrefix).length > 0;
  // Session/host cache files have no source_document and thus no authority_tier;
  // an integrity floor is a source-document query that can't apply to them, so
  // drop them from the union when a floor is set (the Biba-safe default — the
  // model's own session uploads are not auto-trusted above the floor).
  const authorityFloorActive = !!options.authorityFloor;
  // Tags, formats, and metadata are likewise source-document queries a
  // session-file cache row can never satisfy — drop the cache path when any
  // is set instead of returning rows the filter can't have vetted.
  const sdOnlyFilterActive =
    (options.tags?.length ?? 0) > 0 ||
    (options.tagCeiling?.length ?? 0) > 0 ||
    (options.formats?.length ?? 0) > 0 ||
    Object.keys(options.metadata ?? {}).length > 0;
  const denseListByGroup: SearchRow[][] = [];
  for (const group of groupList) {
    const parts = derivedTables
      .filter((t) => t.group === group)
      .map((t) => tablePart(t, { mode: "dense", literal: group.literal }));
    if (
      group.uploadedFileIds.length > 0 &&
      !dateFilterActive &&
      !pathFilterActive &&
      !authorityFloorActive &&
      !sdOnlyFilterActive
    ) {
      parts.push(
        cacheFileSelect(
          group.uploadedFileIds,
          group.meta.modelKey,
          group.meta.passagePrefix,
          group.meta.embeddingModelId,
          group.literal,
          innerLimit,
        ),
      );
    }
    denseListByGroup.push(await runUnion(parts));
  }

  // Emit the ranking + result as a Langfuse "retriever" observation so the
  // trace shows the query and which chunks fed the answer. Nests under the
  // active mcp.tool.handler span. The `langfuse.observation.*` values are
  // masked client-side by the span processor (src/lib/otel/bootstrap.ts)
  // before export, so raw query/chunk text never reaches Langfuse/ClickHouse.
  return withSpan(
    "knowledge.retrieval",
    {
      "langfuse.observation.type": "retriever",
      "langfuse.observation.name": "search_knowledge",
      "langfuse.observation.input": query,
    },
    async (span) => {
      // `precise` mode is hybrid: fuse the per-group dense rankings with one
      // keyword (Swedish full-text) ranking over the same derived tables via
      // Reciprocal Rank Fusion, returning chunk-level hits. (ts_rank is one
      // scale, so the keyword pass is a single cross-table list.) `broad` mode
      // (expand !== false) stays pure dense + page expansion for a single
      // model group — the long-standing behavior — and rank-fuses the
      // per-group dense lists first when the targets span models. The keyword
      // pass uses the raw `query`, not the embedding-prefixed string.
      let rankedHits: SearchHit[];
      if (options.expand === false) {
        const keywordRows =
          derivedTables.length > 0
            ? await runUnion(derivedTables.map((t) => tablePart(t, { mode: "keyword", query })))
            : [];
        rankedHits = fuseRrf([...denseListByGroup, keywordRows], topK, sort);
      } else {
        const rawHits: SearchHit[] =
          denseListByGroup.length === 1
            ? denseListByGroup[0]!.map((r) => rowToHit(r))
            : fuseRrf(denseListByGroup, innerLimit, "relevance");
        rankedHits = await expandSourceDocumentHits(rawHits, topK, sort);
      }

      // Record the retrieved chunk *references* (not full text) as the output —
      // this is the "which chunks were used" view in the Langfuse UI.
      span.setAttribute(
        "langfuse.observation.output",
        JSON.stringify(
          rankedHits.map((h) => ({
            chunkId: h.chunkId,
            sourceId: h.sourceId,
            sourceType: h.sourceType,
            title: h.title,
            score: h.score,
            pageRange: h.pageRange ?? null,
            section: h.section ?? null,
            sourceUrl: h.source_url,
          })),
        ),
      );
      return rankedHits;
    },
  );
}

/** RRF constant — the standard 60; dampens the weight of low-rank hits. */
const RRF_K = 60;

type SortMode = "relevance" | "recency";

/**
 * Inclusive `source_document.effective_date` range predicate, threaded into
 * each per-table SELECT next to `keywordFilter`. References the `sd` alias
 * every builder uses. Returns an empty fragment when neither bound is set, so
 * the WHERE clause is unchanged for non-temporal queries. The bounds are
 * already Zod-validated ISO-8601 strings at the tool layer; cast to timestamptz
 * server-side. A NULL `sd` (session-file rows in the file table) fails the
 * comparison and drops out — the intended behaviour for a content-date filter.
 */
function effectiveDateFilter(dateFrom?: string, dateTo?: string): SQL {
  const clauses: SQL[] = [];
  if (dateFrom) clauses.push(sql` AND sd.effective_date >= ${dateFrom}::timestamptz`);
  if (dateTo) clauses.push(sql` AND sd.effective_date <= ${dateTo}::timestamptz`);
  return clauses.length > 0 ? sql.join(clauses, sql``) : sql.empty();
}

/**
 * Subtree predicate on `source_document.path_text`, shared by every per-table
 * SELECT (all alias source_document as `sd`). Threaded like `dateFilter`. Empty
 * when no/empty prefix, so nothing is filtered. The LIKE pattern is built by the
 * same `pathPrefixLike` helper that mirrors the column's separator, and bound as
 * a parameter so folder names with LIKE metacharacters are matched literally. A
 * NULL `sd.path_text` (crawl pages, uploaded files) fails the LIKE and drops out
 * — the intended behaviour for a folder-scoped query.
 */
function pathPrefixFilter(pathPrefix?: string[]): SQL {
  const path = normalizePath(pathPrefix);
  if (path.length === 0) return sql.empty();
  return sql` AND sd.path_text LIKE ${pathPrefixLike(path)}`;
}

/**
 * Provenance floor (Biba simple-integrity / "no read down") on
 * `sd.authority_tier`, threaded into each per-table SELECT next to the date and
 * path filters. Ordering lives in `AUTHORITY_TIERS` (ascending); `array_position`
 * turns a tier into its rank so a row passes iff its rank is at or above the
 * floor's. A NULL tier coalesces to the default so it is ranked, not dropped on
 * a NULL comparison. Empty fragment when no floor is set.
 */
function authorityFloorFilter(floor?: AuthorityTier): SQL {
  if (!floor) return sql.empty();
  return ladderRankFilter(
    sql`sd.authority_tier`,
    AUTHORITY_TIERS,
    { atLeast: tierRank(floor) },
    DEFAULT_AUTHORITY_TIER,
  );
}

/**
 * Content-tag predicate (ANY-of), threaded into each per-table SELECT next to
 * the date/path/authority filters. A row passes when the document itself
 * (`source_document_tag`) OR its owning source (`resource_tag` on the
 * `data_source` row or the crawl source behind it, scope `content`) carries
 * one of the keys — the doc∪source union that makes source-level tagging work
 * before any per-document tags exist. Collection tags are deliberately
 * excluded (inside a collection-scoped tool they would be a near-no-op).
 * References the `sd`/`ds` aliases every builder carries; NULL parents fail
 * the EXISTS and drop out, which is the intended behaviour for session files.
 */
function tagsFilter(tags?: string[]): SQL {
  if (!tags || tags.length === 0) return sql.empty();
  const keys = sql.raw(tagKeyArrayLiteral(tags));
  return sql` AND (
    EXISTS (
      SELECT 1 FROM source_document_tag sdt
      WHERE sdt.source_document_id = sd.id AND sdt.key = ANY(${keys})
    )
    OR EXISTS (
      SELECT 1 FROM resource_tag rt
      WHERE rt.resource_type = 'data_source' AND rt.resource_id = sd.data_source_id
        AND rt.scope = 'content' AND rt.key = ANY(${keys})
    )
    OR EXISTS (
      SELECT 1 FROM resource_tag rt
      WHERE rt.resource_type = 'crawl_source' AND rt.resource_id = ds.crawl_source_id
        AND rt.scope = 'content' AND rt.key = ANY(${keys})
    )
  )`;
}

/**
 * Format-family predicate on `sd.mime_type`. The families expand to internal
 * MIME constants (never caller strings), so the literal interpolation is safe.
 */
function formatsFilter(formats?: FormatFamily[]): SQL {
  if (!formats || formats.length === 0) return sql.empty();
  const mimes = mimeTypesForFormats(formats);
  const literal = "ARRAY[" + mimes.map((m) => `'${m}'`).join(",") + "]::text[]";
  return sql` AND sd.mime_type = ANY(${sql.raw(literal)})`;
}

/**
 * jsonb containment predicate over `source_document.metadata` — one `@>` probe
 * (ALL pairs must match) backed by the partial `jsonb_path_ops` GIN index. The
 * object is bound as a parameter; a NULL `sd.metadata` fails containment and
 * drops out.
 */
function metadataFilter(metadata?: Record<string, string | number | boolean>): SQL {
  if (!metadata || Object.keys(metadata).length === 0) return sql.empty();
  return sql` AND sd.metadata @> ${JSON.stringify(metadata)}::jsonb`;
}

/**
 * Comparator for `sort: "recency"` — newest `effectiveDate` first, rows without
 * a date sorted last, ties broken by the existing relevance score. Used to
 * reorder the retrieved candidate set before trimming to topK.
 */
function byRecency(a: SearchHit, b: SearchHit): number {
  const ta = a.effectiveDate ? Date.parse(a.effectiveDate) : NaN;
  const tb = b.effectiveDate ? Date.parse(b.effectiveDate) : NaN;
  const va = Number.isNaN(ta) ? -Infinity : ta;
  const vb = Number.isNaN(tb) ? -Infinity : tb;
  if (va !== vb) return vb - va;
  return b.score - a.score;
}

/**
 * How a per-table SELECT ranks and filters its rows.
 *  - `dense`   — cosine kNN over the derived table's `vector` column.
 *  - `keyword` — Postgres full-text rank over `chunk.text_search` (Swedish
 *    config), the keyword half of hybrid search. The derived-table join still
 *    scopes (collection × type); only the score / order / filter change.
 */
type Ranking = { mode: "dense"; literal: string } | { mode: "keyword"; query: string };

function rankExprs(ranking: Ranking, dim: number): { score: SQL; order: SQL; keywordFilter: SQL } {
  if (ranking.mode === "dense") {
    const dist = cosineKnnDistance(sql`d.embedding`, ranking.literal, dim);
    return {
      score: sql`(1 - (${dist}))::float8`,
      order: sql`${dist} ASC`,
      keywordFilter: sql.empty(),
    };
  }
  const tsq = sql`websearch_to_tsquery('swedish', ${ranking.query})`;
  return {
    score: sql`ts_rank(c.text_search, ${tsq})::float8`,
    order: sql`ts_rank(c.text_search, ${tsq}) DESC`,
    keywordFilter: sql` AND c.text_search @@ ${tsq}`,
  };
}

/** Map one raw kNN/keyword row to a `SearchHit`, optionally overriding score. */
function rowToHit(r: SearchRow, scoreOverride?: number): SearchHit {
  return {
    text: r.text,
    source_url: r.source_url,
    title: r.title,
    score: scoreOverride ?? r.score,
    pageRange: r.page_range,
    section: r.section,
    sourceType: r.source_type,
    sourceId: r.source_id,
    chunkId: r.chunk_id,
    sourceDocumentId: r.source_document_id,
    mimeType: r.mime_type,
    crawledAt: normalizeIsoTimestamp(r.crawled_at),
    publishedAt: normalizeIsoTimestamp(r.published_at),
    modifiedAt: normalizeIsoTimestamp(r.modified_at),
    effectiveDate: normalizeIsoTimestamp(r.effective_date),
    authorityTier: r.authority_tier ?? DEFAULT_AUTHORITY_TIER,
    collectionSlug: r.collection_slug,
    linkedFromUrl: r.linked_from_url,
    linkedFromTitle: r.linked_from_title,
    folderPath: r.folder_path ?? null,
  };
}

/**
 * Reciprocal Rank Fusion of N ranked candidate lists keyed by chunk id —
 * one dense list per model group, plus (in `precise` mode) one keyword list.
 * Each list contributes `1 / (RRF_K + rank)` (1-based rank) to a chunk's
 * score; a chunk in several lists sums the contributions. The fused `score`
 * replaces the per-ranker score — cosine scores from different models, and
 * ts_rank, live on different scales and must not be compared directly — and
 * is informational only (display / telemetry), never a threshold. Chunk ids
 * are unique within each pass (a chunk belongs to exactly one collection ×
 * type table), so ranks are unambiguous. A chunk that appears in only one
 * list still competes on that list's contribution alone, so an empty keyword
 * list degrades gracefully to dense-only ordering.
 *
 * `sort: "recency"` reorders the fused hits by `effective_date` (the fused RRF
 * score is preserved on each hit either way) before trimming to topK, so a
 * temporal query returns the most recent of the relevant candidates.
 */
function fuseRrf(lists: SearchRow[][], topK: number, sort: SortMode): SearchHit[] {
  const fused = new Map<string, { row: SearchRow; rrf: number }>();
  for (const rows of lists) {
    rows.forEach((row, i) => {
      const contribution = 1 / (RRF_K + i + 1);
      const existing = fused.get(row.chunk_id);
      if (existing) existing.rrf += contribution;
      else fused.set(row.chunk_id, { row, rrf: contribution });
    });
  }
  const hits = [...fused.values()]
    .sort((a, b) => b.rrf - a.rrf)
    .map(({ row, rrf }) => rowToHit(row, rrf));
  if (sort === "recency") hits.sort(byRecency);
  return hits.slice(0, topK);
}

/** Raw row shape returned by the derived-table / cache kNN union. */
type SearchRow = {
  text: string;
  source_url: string;
  title: string | null;
  page_range: string | null;
  section: string | null;
  score: number;
  source_type: "crawl-page" | "crawl-file" | "file" | "document";
  source_id: string;
  chunk_id: string;
  source_document_id: string | null;
  mime_type: string;
  crawled_at: string | null;
  published_at: string | null;
  modified_at: string | null;
  effective_date: string | null;
  authority_tier: AuthorityTier;
  page_metadata: Record<string, unknown> | null;
  collection_slug: string | null;
  linked_from_url: string | null;
  linked_from_title: string | null;
  /** `array_to_json(sd.path)` — a JS string[] (or null) via the pg driver. */
  folder_path: string[] | null;
};

/**
 * One best-distance-ordered kNN over a page-type derived table (e_service /
 * web_page — always crawled HTML). The LATERAL picks one owning crawl_source
 * within this collection for the `ladan.sourceId` telemetry attribute.
 */
function pageTableSelect(
  name: string,
  collectionId: string,
  ranking: Ranking,
  limit: number,
  sdFilter: SQL,
  dim: number,
): SQL {
  const r = rankExprs(ranking, dim);
  return sql`(
    SELECT
      c.text AS text,
      COALESCE(sd.uri, sd.external_id) AS source_url,
      sd.title AS title,
      c.page_range AS page_range,
      c.section AS section,
      ${r.score} AS score,
      'crawl-page'::text AS source_type,
      COALESCE(ds.crawl_source_id::text, sd.id::text) AS source_id,
      c.id::text AS chunk_id,
      sd.id::text AS source_document_id,
      sd.mime_type AS mime_type,
      COALESCE(sd.fetched_at, sd.updated_at) AS crawled_at,
      sd.published_at AS published_at,
      sd.modified_at AS modified_at,
      sd.effective_date AS effective_date,
      sd.authority_tier AS authority_tier,
      sd.metadata AS page_metadata,
      NULL::text AS collection_slug,
      NULL::text AS linked_from_url,
      NULL::text AS linked_from_title,
      array_to_json(sd.path) AS folder_path
    FROM ${sql.raw(`"${name}"`)} d
    INNER JOIN chunk c ON c.id = d.chunk_id
    INNER JOIN source_document sd ON sd.id = c.source_document_id
    LEFT JOIN data_source ds ON ds.id = sd.data_source_id
    WHERE sd.collection_id = ${collectionId}::uuid
      AND sd.status = 'ready'${r.keywordFilter}${sdFilter}
    ORDER BY ${r.order}
    LIMIT ${limit}
  )`;
}

function documentTableSelect(
  name: string,
  collectionId: string,
  ranking: Ranking,
  limit: number,
  sdFilter: SQL,
  dim: number,
): SQL {
  const r = rankExprs(ranking, dim);
  return sql`(
    SELECT
      c.text AS text,
      CASE
        WHEN sd.kind = 'manual_upload' AND col.slug IS NOT NULL AND uf.id IS NOT NULL
          THEN '/api/collections/' || col.slug || '/files/' || uf.id || '/download'
        ELSE COALESCE(sd.uri, 'source-document://' || sd.external_id)
      END AS source_url,
      COALESCE(sd.title, uf.name) AS title,
      c.page_range AS page_range,
      c.section AS section,
      ${r.score} AS score,
      CASE
        WHEN sd.kind = 'web_page' THEN 'crawl-page'
        WHEN sd.kind = 'file' THEN 'crawl-file'
        WHEN sd.kind = 'manual_upload' THEN 'file'
        ELSE 'document'
      END::text AS source_type,
      CASE
        WHEN sd.kind IN ('web_page', 'file') THEN COALESCE(ds.crawl_source_id::text, sd.id::text)
        WHEN sd.kind = 'manual_upload' THEN COALESCE(uf.id::text, sd.id::text)
        ELSE sd.id::text
      END AS source_id,
      c.id::text AS chunk_id,
      CASE WHEN sd.kind IN ('web_page', 'e_service', 'curated') THEN sd.id::text ELSE NULL::text END AS source_document_id,
      COALESCE(sd.mime_type, uf.mime_type) AS mime_type,
      COALESCE(sd.fetched_at, sd.updated_at) AS crawled_at,
      sd.published_at AS published_at,
      sd.modified_at AS modified_at,
      sd.effective_date AS effective_date,
      sd.authority_tier AS authority_tier,
      sd.metadata AS page_metadata,
      col.slug AS collection_slug,
      sd.metadata->>'linkedFromUrl' AS linked_from_url,
      sd.metadata->>'linkedFromTitle' AS linked_from_title,
      array_to_json(sd.path) AS folder_path
    FROM ${sql.raw(`"${name}"`)} d
    INNER JOIN chunk c ON c.id = d.chunk_id
    INNER JOIN source_document sd ON sd.id = c.source_document_id
    INNER JOIN collection col ON col.id = sd.collection_id
    LEFT JOIN uploaded_file uf ON uf.id = NULLIF(sd.metadata #>> '{legacy,uploadedFileId}', '')::uuid
    LEFT JOIN data_source ds ON ds.id = sd.data_source_id
    WHERE sd.collection_id = ${collectionId}::uuid
      AND sd.status = 'ready'${r.keywordFilter}${sdFilter}
    ORDER BY ${r.order}
    LIMIT ${limit}
  )`;
}

/**
 * kNN over a `file`-type derived table. This table mixes crawled-file documents
 * (chunk→source_document, mime≠html) and uploaded files (chunk→uploaded_file), so we
 * LEFT JOIN both parents and branch on the non-null one for the citation
 * fields — merging what used to be two separate SELECT branches.
 */
function fileTableSelect(
  name: string,
  collectionId: string,
  ranking: Ranking,
  limit: number,
  sdFilter: SQL,
  dim: number,
): SQL {
  const r = rankExprs(ranking, dim);
  return sql`(
    SELECT
      c.text AS text,
      CASE
        WHEN sd.uri IS NOT NULL THEN sd.uri
        WHEN col.slug IS NOT NULL THEN '/api/collections/' || col.slug || '/files/' || uf.id || '/download'
        ELSE '/api/mcp/' || (SELECT slug FROM mcp_server WHERE id = uf.mcp_server_id) || '/files/' || uf.id
      END AS source_url,
      COALESCE(uf.name, sd.title) AS title,
      c.page_range AS page_range,
      c.section AS section,
      ${r.score} AS score,
      CASE WHEN sd.kind = 'file' THEN 'crawl-file' ELSE 'file' END::text AS source_type,
      COALESCE(ds.crawl_source_id::text, uf.id::text, sd.id::text) AS source_id,
      c.id::text AS chunk_id,
      CASE WHEN sd.kind = 'file' THEN sd.id::text ELSE NULL::text END AS source_document_id,
      COALESCE(uf.mime_type, sd.mime_type) AS mime_type,
      COALESCE(sd.fetched_at, sd.updated_at) AS crawled_at,
      sd.published_at AS published_at,
      sd.modified_at AS modified_at,
      sd.effective_date AS effective_date,
      COALESCE(sd.authority_tier, ${DEFAULT_AUTHORITY_TIER}) AS authority_tier,
      sd.metadata AS page_metadata,
      col.slug AS collection_slug,
      sd.metadata->>'linkedFromUrl' AS linked_from_url,
      sd.metadata->>'linkedFromTitle' AS linked_from_title,
      array_to_json(sd.path) AS folder_path
    FROM ${sql.raw(`"${name}"`)} d
    INNER JOIN chunk c ON c.id = d.chunk_id
    LEFT JOIN source_document sd ON sd.id = c.source_document_id
    LEFT JOIN uploaded_file uf ON uf.id = COALESCE(c.uploaded_file_id, NULLIF(sd.metadata #>> '{legacy,uploadedFileId}', '')::uuid)
    LEFT JOIN collection col ON col.id = COALESCE(uf.collection_id, sd.collection_id)
    LEFT JOIN data_source ds ON ds.id = sd.data_source_id
    WHERE true${r.keywordFilter}${sdFilter}
    ORDER BY ${r.order}
    LIMIT ${limit}
  )`;
}

/**
 * kNN over Tier-1 for explicit uploaded-file ids that have no derived table
 * (session/host MCP files). Distance is computed against the cached `real[]`
 * vector rebuilt into a `vector` literal; the cache row is matched by the same
 * `(modelKey, sha256(passagePrefix ‖ text))` key the embedder wrote.
 */
function cacheFileSelect(
  fileIds: string[],
  modelKey: number,
  passagePrefix: string,
  embeddingModelId: string,
  literal: string,
  limit: number,
): SQL {
  const dist = sql`(('[' || array_to_string(ec.embedding, ',') || ']')::vector <=> ${literal}::vector)`;
  return sql`(
    SELECT
      c.text AS text,
      CASE
        WHEN col.slug IS NOT NULL THEN '/api/collections/' || col.slug || '/files/' || uf.id || '/download'
        ELSE '/api/mcp/' || (SELECT slug FROM mcp_server WHERE id = uf.mcp_server_id) || '/files/' || uf.id
      END AS source_url,
      uf.name AS title,
      c.page_range AS page_range,
      c.section AS section,
      (1 - ${dist})::float8 AS score,
      'file'::text AS source_type,
      uf.id::text AS source_id,
      c.id::text AS chunk_id,
      NULL::text AS source_document_id,
      uf.mime_type AS mime_type,
      NULL::timestamptz AS crawled_at,
      NULL::timestamptz AS published_at,
      NULL::timestamptz AS modified_at,
      NULL::timestamptz AS effective_date,
      ${DEFAULT_AUTHORITY_TIER}::text AS authority_tier,
      NULL::jsonb AS page_metadata,
      col.slug AS collection_slug,
      NULL::text AS linked_from_url,
      NULL::text AS linked_from_title,
      NULL::json AS folder_path
    FROM chunk c
    INNER JOIN uploaded_file uf ON uf.id = c.uploaded_file_id
    LEFT JOIN collection col ON col.id = uf.collection_id
    INNER JOIN embedding_cache ec
      ON ec.model_key = ${modelKey}
      AND ec.content_hash = digest(${passagePrefix} || c.text, 'sha256')
    WHERE c.uploaded_file_id = ANY(${sql.raw(idArrayLiteralFor(fileIds))})
      AND c.embedding_model_id = ${embeddingModelId}::uuid
      AND uf.status = 'ready'
    ORDER BY ${dist} ASC
    LIMIT ${limit}
  )`;
}

const SOURCE_DOCUMENT_TEXT_CEILING_CHARS = 12_000;

async function expandSourceDocumentHits(
  rawHits: SearchHit[],
  topK: number,
  sort: SortMode,
): Promise<SearchHit[]> {
  const documentHits: SearchHit[] = [];
  const fileHits: SearchHit[] = [];
  for (const hit of rawHits) {
    if (hit.sourceDocumentId) {
      documentHits.push(hit);
    } else {
      fileHits.push(hit);
    }
  }

  if (documentHits.length === 0) {
    if (sort === "recency") return [...rawHits].sort(byRecency).slice(0, topK);
    return rawHits.slice(0, topK);
  }

  // Group crawl-document hits by source_document_id, keeping the best-scoring hit per document.
  const byDocument = new Map<string, { best: SearchHit; count: number }>();
  for (const hit of documentHits) {
    const sourceDocumentId = hit.sourceDocumentId!;
    const existing = byDocument.get(sourceDocumentId);
    const hitCount = hit.matchedChunks ?? 1;
    if (!existing || hit.score > existing.best.score) {
      byDocument.set(sourceDocumentId, { best: hit, count: (existing?.count ?? 0) + hitCount });
    } else {
      existing.count += hitCount;
    }
  }

  // Fetch the source-document text for all unique crawl documents in one
  // query, truncated to the response ceiling IN SQL — `raw_text` is unbounded
  // (a long page can be megabytes) and everything past the ceiling would be
  // sliced off client-side anyway, so don't ship it.
  const sourceDocumentIds = [...byDocument.keys()];
  const documents = await db.execute(
    sql`SELECT id,
               left(raw_text, ${SOURCE_DOCUMENT_TEXT_CEILING_CHARS}) AS raw_text,
               length(raw_text) AS total_len
        FROM source_document WHERE id = ANY(${sql.raw(idArrayLiteralFor(sourceDocumentIds))})`,
  );
  const textByDocumentId = new Map<string, { text: string; truncated: boolean }>();
  for (const row of documents as unknown as {
    id: string;
    raw_text: string;
    total_len: number;
  }[]) {
    textByDocumentId.set(row.id, {
      text: row.raw_text,
      truncated: row.total_len > SOURCE_DOCUMENT_TEXT_CEILING_CHARS,
    });
  }

  // Build expanded hits — replace chunk text with full document text.
  const expandedHits: SearchHit[] = [];
  for (const [sourceDocumentId, { best, count }] of byDocument) {
    const doc = textByDocumentId.get(sourceDocumentId);
    if (doc) {
      const text = doc.truncated ? doc.text.trimEnd() + "\n\n[...truncated]" : doc.text;
      expandedHits.push({
        ...best,
        text,
        expanded: true,
        matchedChunks: count,
      });
    } else {
      expandedHits.push(best);
    }
  }

  // Merge expanded source-document hits + untouched file hits, order by the
  // requested sort, trim. `recency` ranks by effective_date; otherwise score.
  const merged = [...expandedHits, ...fileHits];
  merged.sort(sort === "recency" ? byRecency : (a, b) => b.score - a.score);
  return merged.slice(0, topK);
}

/**
 * Resolve every collection's pinned embedding model, grouped by model — one
 * group per distinct `embedding_model_id` among the collections, each with a
 * probe collection (handed to deps.embedQuery in tests).
 *
 * Surfaced as its own helper because `kNNOverCollections` (and any future
 * crawler-document tool) needs this preflight; `searchKnowledge` has its own
 * variant that also supports the uploaded-files path.
 */
async function resolveCollectionModelGroups(collectionIds: string[]): Promise<
  Array<{
    meta: {
      embeddingModelId: string;
      modelName: string;
      providerCredentialId: string;
      standbyProviderCredentialId: string | null;
      standbyModelName: string | null;
      dim: number;
      modelKey: number;
      queryPrefix: string | null;
    };
    collectionIds: string[];
    probeCollectionId: string;
  }>
> {
  if (collectionIds.length === 0) {
    throw new Error("kNNOverCollections requires at least one collectionId");
  }
  for (const id of collectionIds) {
    if (!UUID_RE.test(id)) throw new Error(`malformed collectionId: ${id}`);
  }

  const rows = await db
    .select({
      collectionId: collection.id,
      embeddingModelId: collection.embeddingModelId,
      modelName: embeddingModel.modelName,
      providerCredentialId: embeddingModel.providerCredentialId,
      standbyProviderCredentialId: embeddingModel.standbyProviderCredentialId,
      standbyModelName: embeddingModel.standbyModelName,
      dim: embeddingModel.dim,
      modelKey: embeddingModel.seq,
      queryPrefix: embeddingModel.queryPrefix,
    })
    .from(collection)
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .where(inArray(collection.id, collectionIds));

  if (rows.length !== collectionIds.length) {
    const found = new Set(rows.map((r) => r.collectionId));
    const missing = collectionIds.filter((id) => !found.has(id));
    throw new Error(`collection(s) not found: ${missing.join(", ")}`);
  }

  const groups = new Map<
    string,
    Awaited<ReturnType<typeof resolveCollectionModelGroups>>[number]
  >();
  for (const r of rows) {
    const existing = groups.get(r.embeddingModelId);
    if (existing) {
      existing.collectionIds.push(r.collectionId);
      continue;
    }
    groups.set(r.embeddingModelId, {
      meta: {
        embeddingModelId: r.embeddingModelId,
        modelName: r.modelName,
        providerCredentialId: r.providerCredentialId,
        standbyProviderCredentialId: r.standbyProviderCredentialId,
        standbyModelName: r.standbyModelName,
        dim: r.dim,
        modelKey: r.modelKey,
        queryPrefix: r.queryPrefix,
      },
      collectionIds: [r.collectionId],
      probeCollectionId: r.collectionId,
    });
  }
  return [...groups.values()];
}

/** Internal row shape of the kNN union — `chunk_id` keys the RRF fusion. */
type RawSearchRow = RawSearchHit & { chunk_id: string };

/**
 * Run a kNN query over the union of the requested collections' crawler-document
 * chunks (uploaded files are not included — `search_eservices` only cares
 * about crawled pages that carry `source_document.metadata`). Returns one row per
 * matching chunk, ordered by similarity, with `page_metadata` exposed for
 * the caller to project into a domain-specific shape.
 *
 * `embedding <=> :vec` is pgvector's cosine-distance operator; lower =
 * closer, so we ORDER BY ASC. Score is `1 - distance` so larger = more
 * relevant in the response.
 *
 * Collections spanning embedding models are handled like `searchKnowledge`:
 * the query is embedded once per model, each group's tables are ranked among
 * themselves, and the per-group lists are rank-fused (RRF) — raw cosine is
 * never compared across models. With one group (the common case) the raw
 * cosine ordering and scores are returned unchanged.
 */
export async function kNNOverCollections(
  collectionIds: string[],
  query: string,
  topK: number,
  deps: SearchDeps = {},
  types: PageType[] = [...PAGE_TYPES],
): Promise<RawSearchHit[]> {
  const groups = await resolveCollectionModelGroups(collectionIds);

  const rowsByGroup: RawSearchRow[][] = [];
  for (const { meta, collectionIds: groupCollectionIds, probeCollectionId } of groups) {
    const prefixedQuery = meta.queryPrefix ? `${meta.queryPrefix}${query}` : query;
    const queryVec = deps.embedQuery
      ? await deps.embedQuery(probeCollectionId, prefixedQuery)
      : (
          await defaultEmbedQuery(
            {
              id: meta.embeddingModelId,
              modelName: meta.modelName,
              providerCredentialId: meta.providerCredentialId,
              standbyProviderCredentialId: meta.standbyProviderCredentialId,
              standbyModelName: meta.standbyModelName,
            },
            prefixedQuery,
            undefined,
          )
        ).embedding;

    if (queryVec.length !== meta.dim) {
      throw new Error(
        `query vector dim ${queryVec.length} != collections' embedding model dim ${meta.dim}`,
      );
    }

    const literal = "[" + queryVec.join(",") + "]";
    const dist = cosineKnnDistance(sql`d.embedding`, literal, meta.dim);

    // Select the existing (collection × type) derived tables. Each table's
    // identity encodes collection + model + type, so the kNN needs no scoping
    // join. Source-document only (`page_metadata` is what callers project), so the
    // `file` type's uploaded-file rows are skipped via the INNER JOIN to source_document.
    const candidates: string[] = [];
    for (const collectionId of groupCollectionIds) {
      for (const type of types) {
        candidates.push(
          derivedTableName({ collectionId, modelKey: meta.modelKey, dim: meta.dim, type }),
        );
      }
    }
    const existing = await filterExistingTables(candidates);
    const parts: SQL[] = [];
    for (const collectionId of groupCollectionIds) {
      for (const type of types) {
        const name = derivedTableName({
          collectionId,
          modelKey: meta.modelKey,
          dim: meta.dim,
          type,
        });
        if (!existing.has(name)) continue;
        parts.push(sql`(
          SELECT
            c.text AS text,
            COALESCE(sd.uri, sd.external_id) AS source_url,
            sd.title AS title,
            sd.authority_tier AS authority_tier,
            sd.metadata AS page_metadata,
            (1 - (${dist}))::float8 AS score,
            c.id::text AS chunk_id
          FROM ${sql.raw(`"${name}"`)} d
          INNER JOIN chunk c ON c.id = d.chunk_id
          INNER JOIN source_document sd ON sd.id = c.source_document_id
          WHERE sd.kind IN ('e_service', 'web_page', 'feed_entry')
            AND sd.status = 'ready'
          ORDER BY ${dist} ASC
          LIMIT ${topK}
        )`);
      }
    }

    if (parts.length === 0) {
      rowsByGroup.push([]);
      continue;
    }

    const unioned = sql.join(parts, sql` UNION ALL `);
    const hits = await db.execute(sql`
      SELECT * FROM (${unioned}) AS u
      ORDER BY score DESC
      LIMIT ${topK}
    `);
    rowsByGroup.push(hits as unknown as RawSearchRow[]);
  }

  // One model group: raw cosine ordering + scores, unchanged. Several:
  // rank-fuse the per-group lists (RRF keyed by chunk id), score = fused RRF.
  let ranked: { row: RawSearchRow; score: number }[];
  if (rowsByGroup.length === 1) {
    ranked = rowsByGroup[0]!.map((row) => ({ row, score: row.score }));
  } else {
    const fused = new Map<string, { row: RawSearchRow; rrf: number }>();
    for (const rows of rowsByGroup) {
      rows.forEach((row, i) => {
        const contribution = 1 / (RRF_K + i + 1);
        const existing = fused.get(row.chunk_id);
        if (existing) existing.rrf += contribution;
        else fused.set(row.chunk_id, { row, rrf: contribution });
      });
    }
    ranked = [...fused.values()]
      .sort((a, b) => b.rrf - a.rrf)
      .slice(0, topK)
      .map(({ row, rrf }) => ({ row, score: rrf }));
  }

  return ranked.map(({ row, score }) => ({
    text: row.text,
    source_url: row.source_url,
    title: row.title,
    authority_tier: row.authority_tier ?? DEFAULT_AUTHORITY_TIER,
    page_metadata: row.page_metadata ?? null,
    score,
  }));
}

/**
 * Recency listing for `search_feeds` — one row per `feed_entry`
 * source_document ordered by publish date desc, with optional date-range and
 * category filters. Pure SQL over `source_document` (no embedding, no Tier-2
 * tables), so it works even before a collection's feed vectors reconcile.
 * `score` is 0 — these are time-ranked, not relevance-ranked. Returns the
 * `RawSearchHit` shape so `search_feeds` can share one projection.
 */
export async function listRecentFeedEntries(
  collectionIds: string[],
  opts: { since?: string; until?: string; category?: string; topK: number },
): Promise<RawSearchHit[]> {
  if (collectionIds.length === 0) return [];
  for (const id of collectionIds) {
    if (!UUID_RE.test(id)) throw new Error(`malformed collectionId: ${id}`);
  }

  const conds: SQL[] = [
    sql`sd.kind = 'feed_entry'`,
    sql`sd.status = 'ready'`,
    sql`sd.collection_id IN (${sql.join(
      collectionIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`,
  ];
  if (opts.since) conds.push(sql`sd.metadata->>'published' >= ${opts.since}`);
  if (opts.until) conds.push(sql`sd.metadata->>'published' <= ${opts.until}`);
  if (opts.category) conds.push(sql`jsonb_exists(sd.metadata->'categories', ${opts.category})`);

  const rows = await db.execute(sql`
    SELECT
      left(sd.raw_text, 2000) AS text,
      COALESCE(sd.uri, sd.external_id) AS source_url,
      sd.title AS title,
      sd.authority_tier AS authority_tier,
      sd.metadata AS page_metadata,
      0::float8 AS score
    FROM source_document sd
    WHERE ${sql.join(conds, sql` AND `)}
    ORDER BY sd.metadata->>'published' DESC NULLS LAST, sd.fetched_at DESC NULLS LAST
    LIMIT ${opts.topK}
  `);

  return (rows as unknown as RawSearchHit[]).map((r) => ({
    text: r.text,
    source_url: r.source_url,
    title: r.title,
    authority_tier: r.authority_tier ?? DEFAULT_AUTHORITY_TIER,
    page_metadata: r.page_metadata ?? null,
    score: r.score,
  }));
}

async function defaultEmbedQuery(
  modelRef: EmbedderModelRef,
  query: string,
  attribution: Omit<UsageAttribution, "phase"> | undefined,
): Promise<{ embedding: number[]; inputTokens: number; latencyMs: number }> {
  await assertCostCapAllows("embedding");
  const model: EmbeddingModelV3 = await embedderForModelRow(modelRef);
  const startedAt = Date.now();
  const result = await embed({
    model,
    value: query,
    experimental_telemetry: llmTelemetry("search-embed", {
      ...(attribution ?? {}),
      phase: "search-embed",
    }),
  });
  return {
    embedding: result.embedding,
    inputTokens: result.usage?.tokens ?? 0,
    latencyMs: Date.now() - startedAt,
  };
}

// UUID-validated literal builder — see src/lib/db/uuid-array.ts.
const idArrayLiteralFor = uuidArrayLiteral;

// ---------------------------------------------------------------------------
// Scope coverage
// ---------------------------------------------------------------------------

/**
 * Cached "how many indexed documents are in scope" counts, keyed by the sorted
 * collection-id set. Backs the coverage line on search results; counts change
 * slowly (crawls/uploads) while searches are frequent, so a short TTL trades
 * staleness measured in seconds for one fewer query per search.
 */
const scopeCountCache = new Map<string, { count: number; expiresAt: number }>();
const SCOPE_COUNT_TTL_MS = 60_000;

/**
 * Count the ready, indexed documents (source documents + collection-owned
 * uploaded files) in a set of collections — the denominator a model needs to
 * judge how exhaustive a top-k result is ("8 hits out of 12 documents" reads
 * very differently from "8 hits out of 40 000"). TTL-cached per collection set.
 */
export async function countDocumentsInScope(collectionIds: string[]): Promise<number> {
  if (collectionIds.length === 0) return 0;
  const key = [...collectionIds].sort().join(",");
  const cached = scopeCountCache.get(key);
  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.count;

  const idArray = sql.raw(idArrayLiteralFor(collectionIds));
  const result = await db.execute(sql`
    SELECT
      (SELECT COUNT(*) FROM source_document
        WHERE collection_id = ANY(${idArray}) AND status = 'ready')
      +
      (SELECT COUNT(*) FROM uploaded_file
        WHERE collection_id = ANY(${idArray}) AND status = 'ready')
      AS n
  `);
  const raw = (result as unknown as Array<{ n: unknown }>)[0]?.n;
  const count = typeof raw === "bigint" ? Number(raw) : Number(raw ?? 0);
  scopeCountCache.set(key, { count, expiresAt: now + SCOPE_COUNT_TTL_MS });
  return count;
}

/** Test seam: drop the scope-count cache so a test sees fresh counts. */
export function invalidateScopeCountCache(): void {
  scopeCountCache.clear();
  tabularOnlyCache.clear();
}

const tabularOnlyCache = new Map<string, { value: boolean; expiresAt: number }>();

/**
 * True when the scope holds tabular datasets but NO searchable text content —
 * dataset files are deliberately never chunked/embedded, so `search_knowledge`
 * over such a scope is guaranteed zero hits. The tool uses this to redirect
 * the model to the dataset tools instead of returning a "No matches." that
 * downstream analytics would misread as a content gap. TTL-cached like the
 * scope count: a model stuck on the wrong tool can zero-hit repeatedly.
 */
export async function isTabularOnlyScope(collectionIds: string[]): Promise<boolean> {
  if (collectionIds.length === 0) return false;
  const key = [...collectionIds].sort().join(",");
  const cached = tabularOnlyCache.get(key);
  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.value;

  const idArray = sql.raw(idArrayLiteralFor(collectionIds));
  const result = await db.execute(sql`
    SELECT
      (SELECT COUNT(*) FROM source_document
        WHERE collection_id = ANY(${idArray}) AND status = 'ready')
      +
      (SELECT COUNT(*) FROM uploaded_file
        WHERE collection_id = ANY(${idArray}) AND status = 'ready'
          AND tabular_metadata IS NULL)
      AS text_n,
      (SELECT COUNT(*) FROM uploaded_file
        WHERE collection_id = ANY(${idArray}) AND status = 'ready'
          AND tabular_metadata IS NOT NULL)
      AS tab_n
  `);
  const row = (result as unknown as Array<{ text_n: unknown; tab_n: unknown }>)[0];
  const value = Number(row?.text_n ?? 0) === 0 && Number(row?.tab_n ?? 0) > 0;
  tabularOnlyCache.set(key, { value, expiresAt: now + SCOPE_COUNT_TTL_MS });
  return value;
}

/**
 * pg returns timestamptz as a parser-decoded `Date` through drizzle's typed
 * columns, but as the raw lexical form via `db.execute(sql\`…\`)` (the path
 * we use here for the kNN UNION). Normalize to ISO-8601 so downstream is
 * shape-stable regardless of driver version.
 */
function normalizeIsoTimestamp(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    // pg's default `timestamptz` text form (`2026-05-12 08:14:00+00`) parses
    // cleanly through Date — convert to ISO so consumers don't have to.
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? value : d.toISOString();
  }
  return null;
}
