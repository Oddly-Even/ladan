/**
 * Service layer for embedding_model rows.
 *
 * Registering a model lazily creates the matching `chunk_embedding_{dim}`
 * table — that's how a new dim ever appears in the schema. Multiple models
 * sharing a dim reuse the same table (rows are filtered by
 * `embedding_model_id` at query time).
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { embeddingModel, providerCredential } from "@/lib/db/schema";
import { ensureChunkEmbeddingTable } from "@/lib/db/chunk-embedding-tables";
import type { EmbeddingModelRow } from "./types";

export type CreateEmbeddingModelInput = {
  name: string;
  providerCredentialId: string;
  modelName: string;
  dim: number;
  chunkSize?: number;
  chunkOverlap?: number;
  passagePrefix?: string;
  queryPrefix?: string;
  pricingCurrency?: string | null;
  inputPricePerMillion?: string | null;
};

export async function createEmbeddingModel(
  input: CreateEmbeddingModelInput,
): Promise<EmbeddingModelRow> {
  // FK check up-front for a clear error message before DDL runs.
  const [cred] = await db
    .select({ id: providerCredential.id })
    .from(providerCredential)
    .where(eq(providerCredential.id, input.providerCredentialId))
    .limit(1);
  if (!cred) {
    throw new Error(`provider_credential ${input.providerCredentialId} not found`);
  }

  await ensureChunkEmbeddingTable(input.dim);

  const [row] = await db.insert(embeddingModel).values(input).returning();
  if (!row) throw new Error("insert returned no row");
  return row;
}

export async function listEmbeddingModels(): Promise<EmbeddingModelRow[]> {
  return db.select().from(embeddingModel);
}

export async function loadEmbeddingModel(id: string): Promise<EmbeddingModelRow | null> {
  const [row] = await db.select().from(embeddingModel).where(eq(embeddingModel.id, id)).limit(1);
  return row ?? null;
}

export type UpdateEmbeddingModelInput = {
  name?: string;
  chunkSize?: number;
  chunkOverlap?: number;
  passagePrefix?: string;
  queryPrefix?: string;
  /**
   * Pricing block: both fields must be patched together (all-set or all-NULL
   * — DB CHECK enforces this; the API-level Zod schema mirrors it). Use
   * `null` to explicitly clear a previously-set price.
   */
  pricingCurrency?: string | null;
  inputPricePerMillion?: string | null;
};

/**
 * Patch an embedding model. Only the "tunable" fields are accepted — see the
 * comment on `EmbeddingModelUpdateSchema` for why `modelName`, `dim`, and the
 * credential link are intentionally immutable. Returns the updated row or
 * null if the model doesn't exist.
 */
export async function updateEmbeddingModel(
  id: string,
  input: UpdateEmbeddingModelInput,
): Promise<EmbeddingModelRow | null> {
  const patch: Partial<typeof embeddingModel.$inferInsert> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.chunkSize !== undefined) patch.chunkSize = input.chunkSize;
  if (input.chunkOverlap !== undefined) patch.chunkOverlap = input.chunkOverlap;
  if (input.passagePrefix !== undefined) patch.passagePrefix = input.passagePrefix;
  if (input.queryPrefix !== undefined) patch.queryPrefix = input.queryPrefix;
  if (input.pricingCurrency !== undefined) patch.pricingCurrency = input.pricingCurrency;
  if (input.inputPricePerMillion !== undefined)
    patch.inputPricePerMillion = input.inputPricePerMillion;
  if (Object.keys(patch).length === 0) {
    return loadEmbeddingModel(id);
  }
  const [updated] = await db
    .update(embeddingModel)
    .set(patch)
    .where(eq(embeddingModel.id, id))
    .returning();
  return updated ?? null;
}
