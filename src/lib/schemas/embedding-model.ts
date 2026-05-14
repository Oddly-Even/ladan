import { z } from "@/lib/openapi/zod";

export const EmbeddingModelCreateSchema = z
  .object({
    name: z.string().min(1).max(120),
    providerCredentialId: z.uuid(),
    modelName: z.string().min(1).max(120),
    dim: z.number().int().min(1).max(4096),
    /**
     * Tokens per chunk (cl100k_base / tiktoken). Default 512 — a safe
     * middle ground that fits comfortably under every modern embedding
     * model's context window (3-small: 8191, nomic: 8192, BGE-large: 512).
     * Operators can bump for richer retrieval; the upper guard prevents
     * accidentally exceeding the smaller models' limits.
     */
    chunkSize: z.number().int().min(64).max(8000).default(512).optional(),
    chunkOverlap: z.number().int().min(0).max(2000).default(64).optional(),
    /**
     * Prefixes for models that require them (e5: `passage: ` / `query: `,
     * nomic-embed-text: `search_document: ` / `search_query: `, Snowflake
     * Arctic queries need a long instruction, OpenAI + most BGE need
     * nothing). Stored as raw strings.
     */
    passagePrefix: z.string().max(200).default("").optional(),
    queryPrefix: z.string().max(200).default("").optional(),
  })
  .openapi("EmbeddingModelCreate");

/**
 * Patch shape for editing an existing embedding model.
 *
 * Editable: display name, chunking params, prefixes. These only affect
 * *future* ingestion + query embedding — already-stored chunks/embeddings
 * keep the values they were created with until the source is re-crawled.
 *
 * Immutable: `modelName` (wire-level id — changing means a different model),
 * `dim` (determines which `chunk_embedding_{dim}` table the rows live in),
 * `providerCredentialId` (re-pointing would orphan existing embeddings).
 * Operators who need to change those should register a new model and migrate.
 */
export const EmbeddingModelUpdateSchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
    chunkSize: z.number().int().min(64).max(8000).optional(),
    chunkOverlap: z.number().int().min(0).max(2000).optional(),
    passagePrefix: z.string().max(200).optional(),
    queryPrefix: z.string().max(200).optional(),
  })
  .openapi("EmbeddingModelUpdate");

export type EmbeddingModelUpdate = z.infer<typeof EmbeddingModelUpdateSchema>;

export const EmbeddingModelPublicSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    providerCredentialId: z.uuid(),
    modelName: z.string(),
    dim: z.number().int(),
    chunkSize: z.number().int(),
    chunkOverlap: z.number().int(),
    passagePrefix: z.string(),
    queryPrefix: z.string(),
    createdAt: z.iso.datetime(),
  })
  .openapi("EmbeddingModelPublic");

export type EmbeddingModelCreate = z.infer<typeof EmbeddingModelCreateSchema>;
export type EmbeddingModelPublicSerialized = z.infer<typeof EmbeddingModelPublicSchema>;
