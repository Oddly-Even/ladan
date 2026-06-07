/**
 * Registry-backed resolution helpers — the shared seam runtime readers use
 * instead of joining the config tables. Every descriptive config field
 * (model name, dim, prefixes, chunking, pricing, max-input tokens) is read from
 * the active document registry; only the things that must stay relational are
 * still loaded from rows at the point of use:
 *   - the provider credential SECRET (`loadProviderCredential(providerCredentialId)`),
 *   - the collection's ACTIVE embedding-model pin (`collection.embedding_model_id`,
 *     operational state flipped by reconcile / model migration).
 *
 * The returned shapes match the existing `Resolved*Model` service types so the
 * service-layer resolvers can delegate here with no change to their callers.
 *
 * Transitional row fallback: until a deployment has an active config document
 * (config:init seeds it) every model the runtime needs is already a relational
 * row, and tests create models directly. So when the registry has no entry for
 * an id (no active version yet, or a model created outside the document) these
 * helpers fall back to reading the row — identical to the pre-registry behavior.
 * Once seeding is guaranteed (see the config-document migration plan) the
 * fallback is removed and a registry miss becomes a hard error.
 *
 * Source: src/lib/config-engine/active-registry.ts (the maps these read);
 * src/lib/providers/** + src/lib/llm/chat-model.ts (the consumers).
 */
import { eq, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  collection,
  completionModel,
  embeddingModel,
  providerCredential,
  rerankModel,
  transcriptionModel,
} from "@/lib/db/schema";
import {
  rowToCompletionPricing,
  rowToEmbeddingPricing,
  rowToRerankPricing,
  rowToTranscriptionPricing,
} from "@/lib/usage/pricing";
import type { ModelPricing, ProviderKind } from "@/lib/usage/types";
import type { ResolvedCompletionModel } from "@/lib/llm/chat-model";
import type { ResolvedRerankModel } from "@/lib/providers/rerank-models";
import type { ResolvedTranscriptionModel } from "@/lib/providers/transcription-models";
import {
  getActiveConfigRegistry,
  providerKey,
  type ActiveConfigRegistry,
  type RegistryCompletionModel,
  type RegistryEmbeddingModel,
  type RegistryRerankModel,
  type RegistryTranscriptionModel,
} from "./active-registry";

/**
 * A config resource the registry expected to find but could not — either the
 * id/ref is absent from the active document, or its runtime anchor row is
 * missing. Thrown with a stable shape so UI / config-health can render an
 * actionable message rather than a raw join miss.
 */
export class MissingConfigAnchorError extends Error {
  constructor(
    readonly resource: string,
    readonly ref: string,
  ) {
    super(`${resource} "${ref}" is not present in the active config`);
    this.name = "MissingConfigAnchorError";
  }
}

/**
 * Resolved embedding model — the descriptive fields the indexer, reconcile
 * worker, and search path read off the model row today. `seq` (the embedding
 * cache / ce_* table handle) and `dim` come from the registry entry; `seq` is
 * row-sourced at registry-build time but never changes.
 */
export type ResolvedEmbeddingModel = {
  embeddingModelId: string;
  providerCredentialId: string;
  modelName: string;
  providerKind: ProviderKind;
  dim: number;
  seq: number;
  chunkSize: number;
  chunkOverlap: number;
  passagePrefix: string;
  queryPrefix: string;
  pricing: ModelPricing;
};

function providerAnchor(
  registry: ActiveConfigRegistry,
  provider: { kind: ProviderKind; label: string },
): { providerCredentialId: string; providerKind: ProviderKind } {
  const row = registry.providers.byRef.get(providerKey(provider.kind, provider.label));
  if (!row) {
    throw new MissingConfigAnchorError("provider_credential", `${provider.kind} ${provider.label}`);
  }
  return { providerCredentialId: row.id, providerKind: provider.kind };
}

function toEmbedding(
  registry: ActiveConfigRegistry,
  entry: RegistryEmbeddingModel,
): ResolvedEmbeddingModel {
  const provider = providerAnchor(registry, entry.provider);
  if (entry.seq === undefined) {
    // seq is the embedding_cache / ce_* table handle; an embedding model entry
    // without it means the anchor row never carried a seq, which should be
    // impossible for a promoted model.
    throw new MissingConfigAnchorError("embedding_model.seq", entry.id);
  }
  return {
    embeddingModelId: entry.id,
    providerCredentialId: provider.providerCredentialId,
    modelName: entry.modelName,
    providerKind: provider.providerKind,
    dim: entry.dim,
    seq: entry.seq,
    // The create shape declares these with defaults; a spec entry that omits
    // them parses to undefined, so coalesce to the same defaults the DB column
    // and EmbeddingModelCreateShape use (512 / 64 / "" / "").
    chunkSize: entry.chunkSize ?? 512,
    chunkOverlap: entry.chunkOverlap ?? 64,
    passagePrefix: entry.passagePrefix ?? "",
    queryPrefix: entry.queryPrefix ?? "",
    pricing: rowToEmbeddingPricing({
      pricingCurrency: entry.pricingCurrency ?? null,
      inputPricePerMillion: entry.inputPricePerMillion ?? null,
    }),
  };
}

function toCompletion(
  registry: ActiveConfigRegistry,
  entry: RegistryCompletionModel,
): ResolvedCompletionModel {
  const provider = providerAnchor(registry, entry.provider);
  return {
    completionModelId: entry.id,
    providerCredentialId: provider.providerCredentialId,
    modelName: entry.modelName,
    providerKind: provider.providerKind,
    pricing: rowToCompletionPricing({
      pricingCurrency: entry.pricingCurrency ?? null,
      inputPricePerMillion: entry.inputPricePerMillion ?? null,
      outputPricePerMillion: entry.outputPricePerMillion ?? null,
      cachedInputPricePerMillion: entry.cachedInputPricePerMillion ?? null,
    }),
  };
}

function toRerank(registry: ActiveConfigRegistry, entry: RegistryRerankModel): ResolvedRerankModel {
  const provider = providerAnchor(registry, entry.provider);
  return {
    rerankModelId: entry.id,
    providerCredentialId: provider.providerCredentialId,
    modelName: entry.modelName,
    providerKind: provider.providerKind,
    maxInputTokens: entry.maxInputTokens ?? null,
    pricing: rowToRerankPricing({
      pricingCurrency: entry.pricingCurrency ?? null,
      inputPricePerMillion: entry.inputPricePerMillion ?? null,
    }),
  };
}

function toTranscription(
  registry: ActiveConfigRegistry,
  entry: RegistryTranscriptionModel,
): ResolvedTranscriptionModel {
  const provider = providerAnchor(registry, entry.provider);
  return {
    transcriptionModelId: entry.id,
    providerCredentialId: provider.providerCredentialId,
    modelName: entry.modelName,
    providerKind: provider.providerKind,
    pricing: rowToTranscriptionPricing({
      pricingCurrency: entry.pricingCurrency ?? null,
      pricePerMinute: entry.pricePerMinute ?? null,
    }),
  };
}

// --- transitional row fallbacks (removed once seeding is guaranteed) ---------

async function embeddingRow(id: string): Promise<ResolvedEmbeddingModel> {
  const [row] = await db
    .select({
      id: embeddingModel.id,
      providerCredentialId: embeddingModel.providerCredentialId,
      modelName: embeddingModel.modelName,
      dim: embeddingModel.dim,
      seq: embeddingModel.seq,
      chunkSize: embeddingModel.chunkSize,
      chunkOverlap: embeddingModel.chunkOverlap,
      passagePrefix: embeddingModel.passagePrefix,
      queryPrefix: embeddingModel.queryPrefix,
      pricingCurrency: embeddingModel.pricingCurrency,
      inputPricePerMillion: embeddingModel.inputPricePerMillion,
      providerKind: providerCredential.kind,
    })
    .from(embeddingModel)
    .innerJoin(providerCredential, eq(providerCredential.id, embeddingModel.providerCredentialId))
    .where(eq(embeddingModel.id, id))
    .limit(1);
  if (!row) throw new MissingConfigAnchorError("embedding_model", id);
  return {
    embeddingModelId: row.id,
    providerCredentialId: row.providerCredentialId,
    modelName: row.modelName,
    providerKind: row.providerKind,
    dim: row.dim,
    seq: row.seq,
    chunkSize: row.chunkSize,
    chunkOverlap: row.chunkOverlap,
    passagePrefix: row.passagePrefix,
    queryPrefix: row.queryPrefix,
    pricing: rowToEmbeddingPricing(row),
  };
}

async function completionRow(id: string): Promise<ResolvedCompletionModel> {
  const [row] = await db
    .select({
      id: completionModel.id,
      providerCredentialId: completionModel.providerCredentialId,
      modelName: completionModel.modelName,
      pricingCurrency: completionModel.pricingCurrency,
      inputPricePerMillion: completionModel.inputPricePerMillion,
      outputPricePerMillion: completionModel.outputPricePerMillion,
      cachedInputPricePerMillion: completionModel.cachedInputPricePerMillion,
      providerKind: providerCredential.kind,
    })
    .from(completionModel)
    .innerJoin(providerCredential, eq(providerCredential.id, completionModel.providerCredentialId))
    .where(eq(completionModel.id, id))
    .limit(1);
  if (!row) throw new MissingConfigAnchorError("completion_model", id);
  return {
    completionModelId: row.id,
    providerCredentialId: row.providerCredentialId,
    modelName: row.modelName,
    providerKind: row.providerKind,
    pricing: rowToCompletionPricing(row),
  };
}

async function rerankRow(id: string): Promise<ResolvedRerankModel> {
  const [row] = await db
    .select({
      id: rerankModel.id,
      providerCredentialId: rerankModel.providerCredentialId,
      modelName: rerankModel.modelName,
      maxInputTokens: rerankModel.maxInputTokens,
      pricingCurrency: rerankModel.pricingCurrency,
      inputPricePerMillion: rerankModel.inputPricePerMillion,
      providerKind: providerCredential.kind,
    })
    .from(rerankModel)
    .innerJoin(providerCredential, eq(providerCredential.id, rerankModel.providerCredentialId))
    .where(eq(rerankModel.id, id))
    .limit(1);
  if (!row) throw new MissingConfigAnchorError("rerank_model", id);
  return {
    rerankModelId: row.id,
    providerCredentialId: row.providerCredentialId,
    modelName: row.modelName,
    providerKind: row.providerKind,
    maxInputTokens: row.maxInputTokens,
    pricing: rowToRerankPricing(row),
  };
}

async function transcriptionRowByWhere(where: SQL): Promise<ResolvedTranscriptionModel | null> {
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
    .where(where)
    .limit(1);
  if (!row) return null;
  return {
    transcriptionModelId: row.id,
    providerCredentialId: row.providerCredentialId,
    modelName: row.modelName,
    providerKind: row.providerKind,
    pricing: rowToTranscriptionPricing(row),
  };
}

// --- public resolvers (registry-first, row fallback) ------------------------

export async function resolveEmbeddingModelFromRegistry(
  embeddingModelId: string,
): Promise<ResolvedEmbeddingModel> {
  const registry = await getActiveConfigRegistry();
  const entry = registry.embeddingModels.byId.get(embeddingModelId);
  if (entry) return toEmbedding(registry, entry);
  return embeddingRow(embeddingModelId);
}

export async function resolveCompletionModelFromRegistry(
  completionModelId: string,
): Promise<ResolvedCompletionModel> {
  const registry = await getActiveConfigRegistry();
  const entry = registry.completionModels.byId.get(completionModelId);
  if (entry) return toCompletion(registry, entry);
  return completionRow(completionModelId);
}

export async function resolveRerankModelFromRegistry(
  rerankModelId: string,
): Promise<ResolvedRerankModel> {
  const registry = await getActiveConfigRegistry();
  const entry = registry.rerankModels.byId.get(rerankModelId);
  if (entry) return toRerank(registry, entry);
  return rerankRow(rerankModelId);
}

export async function resolveTranscriptionModelFromRegistry(
  transcriptionModelId: string,
): Promise<ResolvedTranscriptionModel> {
  const registry = await getActiveConfigRegistry();
  const entry = registry.transcriptionModels.byId.get(transcriptionModelId);
  if (entry) return toTranscription(registry, entry);
  const row = await transcriptionRowByWhere(eq(transcriptionModel.id, transcriptionModelId));
  if (!row) throw new MissingConfigAnchorError("transcription_model", transcriptionModelId);
  return row;
}

export async function defaultEmbeddingModelFromRegistry(): Promise<ResolvedEmbeddingModel | null> {
  const registry = await getActiveConfigRegistry();
  if (registry.activeVersion && registry.embeddingModels.default) {
    return toEmbedding(registry, registry.embeddingModels.default);
  }
  const [row] = await db
    .select({ id: embeddingModel.id })
    .from(embeddingModel)
    .where(eq(embeddingModel.isDefault, true))
    .limit(1);
  return row ? embeddingRow(row.id) : null;
}

export async function defaultCompletionModelFromRegistry(): Promise<ResolvedCompletionModel | null> {
  const registry = await getActiveConfigRegistry();
  if (registry.activeVersion && registry.completionModels.default) {
    return toCompletion(registry, registry.completionModels.default);
  }
  const [row] = await db
    .select({ id: completionModel.id })
    .from(completionModel)
    .where(eq(completionModel.isDefault, true))
    .limit(1);
  return row ? completionRow(row.id) : null;
}

export async function helperDefaultCompletionModelFromRegistry(): Promise<ResolvedCompletionModel | null> {
  const registry = await getActiveConfigRegistry();
  if (registry.activeVersion && registry.completionModels.helperDefault) {
    return toCompletion(registry, registry.completionModels.helperDefault);
  }
  const [row] = await db
    .select({ id: completionModel.id })
    .from(completionModel)
    .where(eq(completionModel.isHelperDefault, true))
    .limit(1);
  return row ? completionRow(row.id) : null;
}

export async function defaultRerankModelFromRegistry(): Promise<ResolvedRerankModel | null> {
  const registry = await getActiveConfigRegistry();
  if (registry.activeVersion && registry.rerankModels.default) {
    return toRerank(registry, registry.rerankModels.default);
  }
  const [row] = await db
    .select({ id: rerankModel.id })
    .from(rerankModel)
    .where(eq(rerankModel.isDefault, true))
    .limit(1);
  return row ? rerankRow(row.id) : null;
}

export async function defaultTranscriptionModelFromRegistry(): Promise<ResolvedTranscriptionModel | null> {
  const registry = await getActiveConfigRegistry();
  if (registry.activeVersion && registry.transcriptionModels.default) {
    return toTranscription(registry, registry.transcriptionModels.default);
  }
  return transcriptionRowByWhere(eq(transcriptionModel.isDefault, true));
}

/**
 * Resolve the embedding model a collection is CURRENTLY embedded with. The
 * active model is the operational pin `collection.embedding_model_id` (flipped
 * by reconcile / model migration), so it is read from the row; the model's
 * descriptive fields then come from the registry by that id.
 */
export async function resolveCollectionActiveEmbeddingModel(
  collectionId: string,
): Promise<ResolvedEmbeddingModel> {
  const [row] = await db
    .select({ embeddingModelId: collection.embeddingModelId })
    .from(collection)
    .where(eq(collection.id, collectionId))
    .limit(1);
  if (!row) throw new MissingConfigAnchorError("collection", collectionId);
  return resolveEmbeddingModelFromRegistry(row.embeddingModelId);
}
