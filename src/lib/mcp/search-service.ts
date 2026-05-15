/**
 * kNN search service backing the `search_knowledge` MCP tool.
 *
 * Read-path invariants (see plan §Data model):
 *   1. Collection scope: results join through `collection_source`, so a
 *      Collection only sees chunks from sources it explicitly references.
 *   2. Embedding-model scope: `chunk_embedding.embedding_model_id` must
 *      equal `collection.embedding_model_id` — different models can share
 *      `chunk_embedding_{dim}` tables (same dim), and the FK filter is what
 *      keeps their vectors from cross-contaminating search results.
 *   3. Multi-collection: a tool may search across N collections, but they
 *      must all share the same `embedding_model_id` (enforced at write
 *      time, re-verified here as defense in depth). One kNN query, one
 *      ranked list — no cross-model score merging.
 *
 * The query text is embedded with the Collections' shared EmbeddingModel
 * (same provider + same model used at ingest time), so the query vector and
 * stored vectors live in the same space.
 */
import { eq, inArray, sql } from "drizzle-orm";
import { embed } from "ai";
import { db } from "@/lib/db/client";
import { collection, embeddingModel } from "@/lib/db/schema";
import { tableNameForDim } from "@/lib/db/chunk-embedding-tables";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { embeddingModelForCredential } from "@/lib/providers/ai-sdk-factory";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";

export type SearchHit = {
  text: string;
  source_url: string;
  title: string | null;
  score: number;
  /** PDF page or page range ("5" or "5-7") — set when the chunk comes from an uploaded file with paginated structure. */
  pageRange?: string | null;
  /** Heading path ("Intro > Background") — set for DOCX file chunks. */
  section?: string | null;
};

export type SearchDeps = {
  /** Inject a deterministic embedder in tests. Defaults to the real AI SDK factory. */
  embedQuery?: (collectionId: string, query: string) => Promise<number[]>;
};

export async function searchKnowledge(
  collectionIds: string[],
  query: string,
  topK: number,
  deps: SearchDeps = {},
): Promise<SearchHit[]> {
  if (collectionIds.length === 0) {
    throw new Error("searchKnowledge requires at least one collectionId");
  }

  // Resolve each Collection's embedding model and assert they all share
  // one. We deliberately don't try to merge across models — see invariant
  // (3) at the top of the file.
  const rows = await db
    .select({
      collectionId: collection.id,
      embeddingModelId: collection.embeddingModelId,
      modelName: embeddingModel.modelName,
      providerCredentialId: embeddingModel.providerCredentialId,
      dim: embeddingModel.dim,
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

  const firstRow = rows[0]!;
  const meta = {
    embeddingModelId: firstRow.embeddingModelId,
    modelName: firstRow.modelName,
    providerCredentialId: firstRow.providerCredentialId,
    dim: firstRow.dim,
    queryPrefix: firstRow.queryPrefix,
  };
  for (const r of rows) {
    if (r.embeddingModelId !== meta.embeddingModelId) {
      throw new Error(
        `multi-collection search_knowledge requires all collections to share the same embedding_model_id; ` +
          `mismatch on collection ${r.collectionId}`,
      );
    }
  }

  // Apply the model's query prefix (e5/nomic/Arctic etc. need this — see
  // the embedding_model.queryPrefix column doc for the full rationale).
  // Tests inject their own embedder via `deps.embedQuery` and bypass this
  // — fine because their deterministic embedder doesn't care about prefixes.
  const prefixedQuery = meta.queryPrefix ? `${meta.queryPrefix}${query}` : query;
  const queryVec = deps.embedQuery
    ? await deps.embedQuery(firstRow.collectionId, prefixedQuery)
    : await defaultEmbedQuery(meta.providerCredentialId, meta.modelName, prefixedQuery);

  if (queryVec.length !== meta.dim) {
    throw new Error(
      `query vector dim ${queryVec.length} != collections' embedding model dim ${meta.dim}`,
    );
  }

  const tableName = tableNameForDim(meta.dim);
  const literal = "[" + queryVec.join(",") + "]";

  // Build an ARRAY[...]::uuid[] literal from validated UUIDs (each value
  // was already checked by `SearchKnowledgeConfigSchema.uuid()` at write
  // time, plus the DB column is uuid, but we re-assert the regex here
  // before string interpolation as defense in depth).
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  for (const id of collectionIds) {
    if (!UUID_RE.test(id)) throw new Error(`malformed collectionId: ${id}`);
  }
  const idArrayLiteral = "ARRAY[" + collectionIds.map((id) => `'${id}'`).join(",") + "]::uuid[]";

  // kNN over the union of the requested collections, federated across two
  // content sources: crawled pages AND operator-uploaded files. The two
  // branches are UNIONed before the final ORDER+LIMIT. Each branch uses its
  // own kNN-friendly index walk (`embedding <=> :vec` is pgvector's cosine
  // distance — lower = closer). Score is `1 - distance` so larger = more
  // relevant; the outer sort orders by score DESC.
  //
  // Per-branch LIMIT of `topK * 2` lets each source contribute generously
  // without scanning the full table — the outer LIMIT trims the merged set.
  const innerLimit = topK * 2;
  const hits = await db.execute(sql`
    SELECT * FROM (
      -- Page-bound chunks (crawled web content)
      SELECT
        c.text                                              AS text,
        p.url                                               AS source_url,
        p.title                                             AS title,
        NULL::text                                          AS page_range,
        NULL::text                                          AS section,
        (1 - (e.embedding <=> ${literal}::vector))::float8  AS score
      FROM ${sql.raw(`"${tableName}"`)} e
      INNER JOIN chunk c             ON c.id = e.chunk_id AND c.page_id IS NOT NULL
      INNER JOIN page p              ON p.id = c.page_id
      INNER JOIN crawl_source cs     ON cs.id = p.source_crawl_source_id
      INNER JOIN collection_source x ON x.crawl_source_id = cs.id
      WHERE x.collection_id        = ANY(${sql.raw(idArrayLiteral)})
        AND e.embedding_model_id   = ${meta.embeddingModelId}::uuid
      ORDER BY e.embedding <=> ${literal}::vector ASC
      LIMIT ${innerLimit}
    )
    UNION ALL
    SELECT * FROM (
      -- File-bound chunks (operator-uploaded files)
      SELECT
        c.text                                              AS text,
        '/api/collections/' || col.slug || '/files/' || uf.id || '/download' AS source_url,
        uf.name                                             AS title,
        c.page_range                                        AS page_range,
        c.section                                           AS section,
        (1 - (e.embedding <=> ${literal}::vector))::float8  AS score
      FROM ${sql.raw(`"${tableName}"`)} e
      INNER JOIN chunk c            ON c.id = e.chunk_id AND c.uploaded_file_id IS NOT NULL
      INNER JOIN uploaded_file uf   ON uf.id = c.uploaded_file_id
      INNER JOIN collection col     ON col.id = uf.collection_id
      WHERE uf.collection_id       = ANY(${sql.raw(idArrayLiteral)})
        AND uf.status              = 'ready'
        AND e.embedding_model_id   = ${meta.embeddingModelId}::uuid
      ORDER BY e.embedding <=> ${literal}::vector ASC
      LIMIT ${innerLimit}
    )
    ORDER BY score DESC
    LIMIT ${topK}
  `);

  type Row = {
    text: string;
    source_url: string;
    title: string | null;
    page_range: string | null;
    section: string | null;
    score: number;
  };

  return (hits as unknown as Row[]).map((r) => ({
    text: r.text,
    source_url: r.source_url,
    title: r.title,
    score: r.score,
    pageRange: r.page_range,
    section: r.section,
  }));
}

async function defaultEmbedQuery(
  providerCredentialId: string,
  modelName: string,
  query: string,
): Promise<number[]> {
  const cred = await loadProviderCredential(providerCredentialId);
  if (!cred) throw new Error(`provider_credential ${providerCredentialId} not found`);
  const model: EmbeddingModelV3 = embeddingModelForCredential(cred, modelName);
  const { embedding } = await embed({ model, value: query });
  return embedding;
}
