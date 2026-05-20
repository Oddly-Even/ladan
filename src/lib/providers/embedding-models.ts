/**
 * Service layer for embedding_model rows.
 *
 * Registering a model lazily creates the matching `chunk_embedding_{dim}`
 * table — that's how a new dim ever appears in the schema. Multiple models
 * sharing a dim reuse the same table (rows are filtered by
 * `embedding_model_id` at query time).
 */
import { count, eq } from "drizzle-orm";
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

  // Auto-default-when-empty: if no embedding model is currently marked as
  // default, the new row claims that slot. Subsequent creates stay
  // non-default until the operator explicitly toggles. Wrapped in a
  // transaction so the "no default exists" check and the insert can't be
  // interleaved with a concurrent create that would also try to claim
  // default — the partial unique index is the ultimate guard, but the tx
  // gives a clean error path.
  return db.transaction(async (tx) => {
    const [counted] = await tx
      .select({ count: count() })
      .from(embeddingModel)
      .where(eq(embeddingModel.isDefault, true));
    const isDefault = (counted?.count ?? 0) === 0;
    const [row] = await tx
      .insert(embeddingModel)
      .values({ ...input, isDefault })
      .returning();
    if (!row) throw new Error("insert returned no row");
    return row;
  });
}

export async function listEmbeddingModels(): Promise<EmbeddingModelRow[]> {
  return db.select().from(embeddingModel);
}

export async function loadEmbeddingModel(id: string): Promise<EmbeddingModelRow | null> {
  const [row] = await db.select().from(embeddingModel).where(eq(embeddingModel.id, id)).limit(1);
  return row ?? null;
}

/**
 * The single embedding model flagged `is_default = true`, or null when no
 * default has been set yet. Used by the operator UI to pre-fill the
 * embedding-model select on the new-collection dialog and the
 * file-workbench template parameter form.
 */
export async function loadDefaultEmbeddingModel(): Promise<EmbeddingModelRow | null> {
  const [row] = await db
    .select()
    .from(embeddingModel)
    .where(eq(embeddingModel.isDefault, true))
    .limit(1);
  return row ?? null;
}

/**
 * Flip the default flag onto the row matched by `id`. Clears any
 * pre-existing default in the same transaction so the partial unique
 * index never sees a moment with two true values. Returns the updated row
 * or null when no row matches.
 */
export async function setEmbeddingModelDefault(id: string): Promise<EmbeddingModelRow | null> {
  return db.transaction(async (tx) => {
    await tx
      .update(embeddingModel)
      .set({ isDefault: false })
      .where(eq(embeddingModel.isDefault, true));
    const [row] = await tx
      .update(embeddingModel)
      .set({ isDefault: true })
      .where(eq(embeddingModel.id, id))
      .returning();
    return row ?? null;
  });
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
