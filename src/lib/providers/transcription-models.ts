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
import {
  resolveTranscriptionModelFromRegistry,
  defaultTranscriptionModelFromRegistry,
} from "@/lib/config-engine/registry-lookups";
import {
  getActiveConfigRegistry,
  type RegistryTranscriptionModel,
} from "@/lib/config-engine/active-registry";
import type { ModelPricing, ProviderKind } from "@/lib/usage/types";
import type { TranscriptionModelRow } from "./types";

function overlayTranscriptionRow(
  row: TranscriptionModelRow,
  entry: RegistryTranscriptionModel,
  isDefault: boolean,
): TranscriptionModelRow {
  return {
    ...row,
    name: entry.name,
    modelName: entry.modelName,
    pricingCurrency: entry.pricingCurrency ?? null,
    pricePerMinute: entry.pricePerMinute ?? null,
    isDefault,
  };
}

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
  const registry = await getActiveConfigRegistry();
  const rows = await db.select().from(transcriptionModel);
  if (!registry.activeVersion) return rows;
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const defaultId = registry.transcriptionModels.default?.id ?? null;
  const out: TranscriptionModelRow[] = [];
  for (const entry of registry.transcriptionModels.all) {
    const row = rowById.get(entry.id);
    if (row) out.push(overlayTranscriptionRow(row, entry, entry.id === defaultId));
  }
  return out;
}

export async function loadTranscriptionModel(id: string): Promise<TranscriptionModelRow | null> {
  const [row] = await db
    .select()
    .from(transcriptionModel)
    .where(eq(transcriptionModel.id, id))
    .limit(1);
  if (!row) return null;
  const registry = await getActiveConfigRegistry();
  const entry = registry.activeVersion ? registry.transcriptionModels.byId.get(id) : undefined;
  return entry
    ? overlayTranscriptionRow(row, entry, registry.transcriptionModels.default?.id === id)
    : row;
}

/**
 * The deployment default transcription model (bare row), or null when none is
 * registered. Sibling of `loadDefaultEmbeddingModel` / `loadDefaultCompletionModel`
 * — used by template provisioning to back-fill an omitted transcription model.
 * For the resolved-with-pricing shape used at audio-ingest time, use
 * `resolveDefaultTranscriptionModel` instead.
 */
export async function loadDefaultTranscriptionModel(): Promise<TranscriptionModelRow | null> {
  const registry = await getActiveConfigRegistry();
  if (registry.activeVersion && registry.transcriptionModels.default) {
    const entry = registry.transcriptionModels.default;
    const [row] = await db
      .select()
      .from(transcriptionModel)
      .where(eq(transcriptionModel.id, entry.id))
      .limit(1);
    if (row) return overlayTranscriptionRow(row, entry, true);
  }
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

export async function resolveTranscriptionModel(
  transcriptionModelId: string,
): Promise<ResolvedTranscriptionModel> {
  return resolveTranscriptionModelFromRegistry(transcriptionModelId);
}

/**
 * Resolve the single default transcription model — the one the audio-ingest
 * path uses. Returns null when no transcription model is registered yet.
 */
export async function resolveDefaultTranscriptionModel(): Promise<ResolvedTranscriptionModel | null> {
  return defaultTranscriptionModelFromRegistry();
}
