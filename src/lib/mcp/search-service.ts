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
 *
 * The query text is embedded with the Collection's pinned EmbeddingModel
 * (same provider + same model used at ingest time), so the query vector and
 * stored vectors live in the same space.
 */
import { eq, sql } from "drizzle-orm";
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
};

export type SearchDeps = {
  /** Inject a deterministic embedder in tests. Defaults to the real AI SDK factory. */
  embedQuery?: (collectionId: string, query: string) => Promise<number[]>;
};

export async function searchKnowledge(
  collectionId: string,
  query: string,
  topK: number,
  deps: SearchDeps = {},
): Promise<SearchHit[]> {
  // Resolve the Collection's embedding model + dim. Single round-trip.
  const [meta] = await db
    .select({
      embeddingModelId: collection.embeddingModelId,
      modelName: embeddingModel.modelName,
      providerCredentialId: embeddingModel.providerCredentialId,
      dim: embeddingModel.dim,
      queryPrefix: embeddingModel.queryPrefix,
    })
    .from(collection)
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .where(eq(collection.id, collectionId))
    .limit(1);

  if (!meta) throw new Error(`collection ${collectionId} not found`);

  // Apply the model's query prefix (e5/nomic/Arctic etc. need this — see
  // the embedding_model.queryPrefix column doc for the full rationale).
  // Tests inject their own embedder via `deps.embedQuery` and bypass this
  // — fine because their deterministic embedder doesn't care about prefixes.
  const prefixedQuery = meta.queryPrefix ? `${meta.queryPrefix}${query}` : query;
  const queryVec = deps.embedQuery
    ? await deps.embedQuery(collectionId, prefixedQuery)
    : await defaultEmbedQuery(meta.providerCredentialId, meta.modelName, prefixedQuery);

  if (queryVec.length !== meta.dim) {
    throw new Error(
      `query vector dim ${queryVec.length} != collection's embedding model dim ${meta.dim}`,
    );
  }

  const tableName = tableNameForDim(meta.dim);
  const literal = "[" + queryVec.join(",") + "]";

  // kNN with the two invariant filters. `embedding <=> :vec` is pgvector's
  // cosine-distance operator; lower = closer, so we ORDER BY ASC.
  // Score is `1 - distance` so larger = more relevant in the response.
  const rows = await db.execute(sql`
    SELECT
      c.text                                              AS text,
      p.url                                               AS source_url,
      p.title                                             AS title,
      (1 - (e.embedding <=> ${literal}::vector))::float8  AS score
    FROM ${sql.raw(`"${tableName}"`)} e
    INNER JOIN chunk c             ON c.id = e.chunk_id
    INNER JOIN page p              ON p.id = c.page_id
    INNER JOIN crawl_source cs     ON cs.id = p.source_crawl_source_id
    INNER JOIN collection_source x ON x.crawl_source_id = cs.id
    WHERE x.collection_id        = ${collectionId}::uuid
      AND e.embedding_model_id   = ${meta.embeddingModelId}::uuid
    ORDER BY e.embedding <=> ${literal}::vector ASC
    LIMIT ${topK}
  `);

  return (rows as unknown as SearchHit[]).map((r) => ({
    text: r.text,
    source_url: r.source_url,
    title: r.title,
    score: r.score,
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
