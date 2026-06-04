/**
 * Service layer for `transcription_model` rows — mirrors the rerank-model
 * service shape (pick credential → register model → single default → factory
 * loads the row at use time). Transcription is priced per minute of audio.
 *
 * Unlike rerank/completion models, transcription models are not pinned by a
 * tool config id — the audio-ingest path resolves the single **default**
 * model. So there is no per-tool usage gate; deleting the default just makes
 * the next audio ingest fail with a clear "no transcription model configured"
 * error (hard-remove posture — see CLAUDE.md).
 */
import { count, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { providerCredential, transcriptionModel } from "@/lib/db/schema";
import { rowToTranscriptionPricing } from "@/lib/usage/pricing";
import type { ModelPricing, ProviderKind } from "@/lib/usage/types";
import type { TranscriptionModelRow } from "./types";

export type CreateTranscriptionModelInput = {
  name: string;
  providerCredentialId: string;
  modelName: string;
  pricingCurrency?: string | null;
  pricePerMinute?: string | null;
};

export async function createTranscriptionModel(
  input: CreateTranscriptionModelInput,
): Promise<TranscriptionModelRow> {
  const [cred] = await db
    .select({ id: providerCredential.id })
    .from(providerCredential)
    .where(eq(providerCredential.id, input.providerCredentialId))
    .limit(1);
  if (!cred) {
    throw new Error(`provider_credential ${input.providerCredentialId} not found`);
  }

  // Auto-default-when-empty — mirror of createRerankModel.
  return db.transaction(async (tx) => {
    const [defaultCounted] = await tx
      .select({ count: count() })
      .from(transcriptionModel)
      .where(eq(transcriptionModel.isDefault, true));
    const isDefault = (defaultCounted?.count ?? 0) === 0;
    const [row] = await tx
      .insert(transcriptionModel)
      .values({ ...input, isDefault })
      .returning();
    if (!row) throw new Error("insert returned no row");
    return row;
  });
}

export async function listTranscriptionModels(): Promise<TranscriptionModelRow[]> {
  return db.select().from(transcriptionModel);
}

export async function loadTranscriptionModel(id: string): Promise<TranscriptionModelRow | null> {
  const [row] = await db
    .select()
    .from(transcriptionModel)
    .where(eq(transcriptionModel.id, id))
    .limit(1);
  return row ?? null;
}

/**
 * The deployment default transcription model (bare row), or null when none is
 * registered. Sibling of `loadDefaultEmbeddingModel` / `loadDefaultCompletionModel`
 * — used by template provisioning to back-fill an omitted transcription model.
 * For the resolved-with-pricing shape used at audio-ingest time, use
 * `resolveDefaultTranscriptionModel` instead.
 */
export async function loadDefaultTranscriptionModel(): Promise<TranscriptionModelRow | null> {
  const [row] = await db
    .select()
    .from(transcriptionModel)
    .where(eq(transcriptionModel.isDefault, true))
    .limit(1);
  return row ?? null;
}

/**
 * Flip the default flag onto `id`. Verify the target row exists (and lock it)
 * BEFORE clearing the current default — otherwise a stale UI action or bad id
 * would clear every default and set none, leaving audio ingest with "no
 * transcription model configured". Returns null (and leaves the existing
 * default intact) when `id` is unknown.
 */
export async function setTranscriptionModelDefault(
  id: string,
): Promise<TranscriptionModelRow | null> {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select({ id: transcriptionModel.id })
      .from(transcriptionModel)
      .where(eq(transcriptionModel.id, id))
      .for("update")
      .limit(1);
    if (!target) return null;
    await tx
      .update(transcriptionModel)
      .set({ isDefault: false })
      .where(eq(transcriptionModel.isDefault, true));
    const [row] = await tx
      .update(transcriptionModel)
      .set({ isDefault: true })
      .where(eq(transcriptionModel.id, id))
      .returning();
    return row ?? null;
  });
}

export type UpdateTranscriptionModelInput = {
  name?: string;
  pricingCurrency?: string | null;
  pricePerMinute?: string | null;
};

export async function updateTranscriptionModel(
  id: string,
  input: UpdateTranscriptionModelInput,
): Promise<TranscriptionModelRow | null> {
  const patch: Partial<typeof transcriptionModel.$inferInsert> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.pricingCurrency !== undefined) patch.pricingCurrency = input.pricingCurrency;
  if (input.pricePerMinute !== undefined) patch.pricePerMinute = input.pricePerMinute;
  if (Object.keys(patch).length === 0) return loadTranscriptionModel(id);

  const [updated] = await db
    .update(transcriptionModel)
    .set(patch)
    .where(eq(transcriptionModel.id, id))
    .returning();
  return updated ?? null;
}

export type DeleteTranscriptionModelResult =
  | { deleted: true }
  | { deleted: false; reason: "not_found" };

export async function deleteTranscriptionModel(
  id: string,
): Promise<DeleteTranscriptionModelResult> {
  const [row] = await db
    .delete(transcriptionModel)
    .where(eq(transcriptionModel.id, id))
    .returning({ id: transcriptionModel.id });
  if (!row) return { deleted: false, reason: "not_found" };
  return { deleted: true };
}

/**
 * Resolved transcription-model pair: what the AI SDK factory + usage recorder
 * need. Mirrors `resolveRerankModel`.
 */
export type ResolvedTranscriptionModel = {
  transcriptionModelId: string;
  providerCredentialId: string;
  modelName: string;
  providerKind: ProviderKind;
  pricing: ModelPricing;
};

function toResolved(row: {
  id: string;
  providerCredentialId: string;
  modelName: string;
  pricingCurrency: string | null;
  pricePerMinute: string | null;
  providerKind: ProviderKind;
}): ResolvedTranscriptionModel {
  return {
    transcriptionModelId: row.id,
    providerCredentialId: row.providerCredentialId,
    modelName: row.modelName,
    providerKind: row.providerKind,
    pricing: rowToTranscriptionPricing(row),
  };
}

export async function resolveTranscriptionModel(
  transcriptionModelId: string,
): Promise<ResolvedTranscriptionModel> {
  const [row] = await db
    .select({
      id: transcriptionModel.id,
      providerCredentialId: transcriptionModel.providerCredentialId,
      modelName: transcriptionModel.modelName,
      pricingCurrency: transcriptionModel.pricingCurrency,
      pricePerMinute: transcriptionModel.pricePerMinute,
      providerKind: providerCredential.kind,
    })
    .from(transcriptionModel)
    .innerJoin(
      providerCredential,
      eq(providerCredential.id, transcriptionModel.providerCredentialId),
    )
    .where(eq(transcriptionModel.id, transcriptionModelId))
    .limit(1);
  if (!row) {
    throw new Error(`transcription_model ${transcriptionModelId} not found`);
  }
  return toResolved(row);
}

/**
 * Resolve the single default transcription model — the one the audio-ingest
 * path uses. Returns null when no transcription model is registered yet.
 */
export async function resolveDefaultTranscriptionModel(): Promise<ResolvedTranscriptionModel | null> {
  const [row] = await db
    .select({
      id: transcriptionModel.id,
      providerCredentialId: transcriptionModel.providerCredentialId,
      modelName: transcriptionModel.modelName,
      pricingCurrency: transcriptionModel.pricingCurrency,
      pricePerMinute: transcriptionModel.pricePerMinute,
      providerKind: providerCredential.kind,
    })
    .from(transcriptionModel)
    .innerJoin(
      providerCredential,
      eq(providerCredential.id, transcriptionModel.providerCredentialId),
    )
    .where(eq(transcriptionModel.isDefault, true))
    .limit(1);
  return row ? toResolved(row) : null;
}
