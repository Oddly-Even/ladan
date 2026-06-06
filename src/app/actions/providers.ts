"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authzFromSession } from "@/lib/auth/authz";
import { ProviderCredentialCreateShape } from "@/lib/schemas/provider-credential";
import {
  EmbeddingModelCreateSchema,
  EmbeddingModelUpdateSchema,
} from "@/lib/schemas/embedding-model";
import {
  CompletionModelCreateSchema,
  CompletionModelUpdateSchema,
} from "@/lib/schemas/completion-model";
import { RerankModelCreateSchema, RerankModelUpdateSchema } from "@/lib/schemas/rerank-model";
import {
  TranscriptionModelCreateSchema,
  TranscriptionModelUpdateSchema,
} from "@/lib/schemas/transcription-model";
import {
  cleanupModelMigrationCommand,
  discardModelMigrationCommand,
  getModelMigrationProgressCommand,
  listCompletionModelsCommand,
  listEmbeddingModelsCommand,
  listModelMigrationsCommand,
  listProviderCredentialsCommand,
  listRerankModelsCommand,
  listTranscriptionModelsCommand,
  modelAvailabilityCommand,
  rollbackModelMigrationCommand,
  startModelMigrationCommand,
} from "@/lib/commands/providers";
import { stageWorkingDraftCommand } from "@/lib/commands/config-versions";
import { buildResolveCtx } from "@/lib/config-engine/ctx";
import type { ModelRef, SpecProviderCredential } from "@/lib/config-engine/spec";
import {
  removeCompletionModel,
  removeEmbeddingModel,
  removeProviderCredential,
  removeRerankModel,
  removeTranscriptionModel,
  setCompletionModelDefault,
  setCompletionModelHelperDefault,
  setEmbeddingModelDefault,
  setRerankModelDefault,
  setTranscriptionModelDefault,
  updateCompletionModelInSpec,
  updateEmbeddingModelInSpec,
  updateRerankModelInSpec,
  updateTranscriptionModelInSpec,
  upsertCompletionModel,
  upsertEmbeddingModel,
  upsertProviderCredential,
  upsertRerankModel,
  upsertTranscriptionModel,
} from "@/lib/config-engine/transforms";

/** Provider create stages kind/label/baseUrl; the API key is supplied at promote. */
const ProviderCredentialStageSchema = z.object({
  kind: ProviderCredentialCreateShape.kind,
  label: ProviderCredentialCreateShape.label,
  baseUrl: ProviderCredentialCreateShape.baseUrl,
});

// Model create/edit/delete/set-default stage into the working draft (config is
// the sole writer); nothing takes effect until the draft is promoted. A model's
// natural key in the document is its provider ref + wire model name, so we map
// the picked providerCredentialId → ProviderRef (and an existing model's id →
// ModelRef) before staging. Model-migration ops stay direct — they re-embed
// live data and are runtime, not configuration. Provider-credential create/delete
// also stay direct for now (their API key is supplied at promote — rerouted
// separately).

type ModelRow = { id: string; providerCredentialId: string; modelName: string };

/** Map an existing model row id → its portable ModelRef (provider ref + wire name). */
async function modelRefFromId(rows: ModelRow[], id: string): Promise<ModelRef> {
  const ctx = await buildResolveCtx();
  const row = rows.find((m) => m.id === id);
  if (!row) throw new Error(`model ${id} not found`);
  const provider = ctx.providerRefById(row.providerCredentialId);
  if (!provider)
    throw new Error(
      `provider credential ${row.providerCredentialId} is not in the config document`,
    );
  return { provider, modelName: row.modelName };
}

/** Resolve a picked providerCredentialId → ProviderRef for a create. */
async function providerRefFromId(providerCredentialId: string): Promise<ModelRef["provider"]> {
  const ctx = await buildResolveCtx();
  const provider = ctx.providerRefById(providerCredentialId);
  if (!provider) {
    throw new Error(`provider credential ${providerCredentialId} is not in the config document`);
  }
  return provider;
}

function revalidateProviders() {
  revalidatePath("/", "layout");
  revalidatePath("/providers");
}

// --- reads ----------------------------------------------------------------

export async function listProviderCredentialsAction() {
  return listProviderCredentialsCommand(await authzFromSession());
}

export async function listEmbeddingModelsAction() {
  return listEmbeddingModelsCommand(await authzFromSession());
}

export async function listCompletionModelsAction() {
  return listCompletionModelsCommand(await authzFromSession());
}

export async function listRerankModelsAction() {
  return listRerankModelsCommand(await authzFromSession());
}

export async function listTranscriptionModelsAction() {
  return listTranscriptionModelsCommand(await authzFromSession());
}

/**
 * Lightweight presence check used by the template UI to gate the
 * `deep_retrieve` toggle: it needs a judge (completion) model and a rerank
 * model registered before it can be enabled.
 */
export async function getModelAvailabilityAction(): Promise<{
  hasCompletionModel: boolean;
  hasRerankModel: boolean;
}> {
  return modelAvailabilityCommand(await authzFromSession());
}

// --- provider credentials (staged; API key supplied at promote) ------------

export async function createProviderCredentialAction(input: unknown) {
  const parsed = ProviderCredentialStageSchema.parse(input);
  // apiKeyRef is omitted on purpose: secrets never live in the document. The
  // draft validates with a "secret to supply at promote" warning, and the
  // operator enters the key when promoting in /config (the resolvedSpec path).
  const entry: SpecProviderCredential = {
    kind: parsed.kind,
    label: parsed.label,
    ...(parsed.baseUrl ? { baseUrl: parsed.baseUrl } : {}),
  };
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    upsertProviderCredential(spec, entry),
  );
  revalidateProviders();
  return res;
}

export async function deleteProviderCredentialAction(id: string) {
  const ctx = await buildResolveCtx();
  const ref = ctx.providerRefById(id);
  if (!ref) throw new Error(`provider credential ${id} is not in the config document`);
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    removeProviderCredential(spec, ref),
  );
  revalidateProviders();
  return res;
}

// --- embedding models (staged) --------------------------------------------

export async function createEmbeddingModelAction(input: unknown) {
  const { providerCredentialId, ...rest } = EmbeddingModelCreateSchema.parse(input);
  const provider = await providerRefFromId(providerCredentialId);
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    upsertEmbeddingModel(spec, { provider, ...rest }),
  );
  revalidateProviders();
  return res;
}

export async function updateEmbeddingModelAction(id: string, input: unknown) {
  const authz = await authzFromSession();
  const ref = await modelRefFromId(await listEmbeddingModelsCommand(authz), id);
  const patch = EmbeddingModelUpdateSchema.parse(input);
  const res = await stageWorkingDraftCommand(authz, (spec) =>
    updateEmbeddingModelInSpec(spec, ref, patch),
  );
  revalidateProviders();
  return res;
}

export async function deleteEmbeddingModelAction(id: string) {
  const authz = await authzFromSession();
  const ref = await modelRefFromId(await listEmbeddingModelsCommand(authz), id);
  const res = await stageWorkingDraftCommand(authz, (spec) => removeEmbeddingModel(spec, ref));
  revalidateProviders();
  return res;
}

export async function setEmbeddingModelDefaultAction(id: string) {
  const authz = await authzFromSession();
  const ref = await modelRefFromId(await listEmbeddingModelsCommand(authz), id);
  const res = await stageWorkingDraftCommand(authz, (spec) => setEmbeddingModelDefault(spec, ref));
  revalidateProviders();
  return res;
}

// --- completion models (staged) -------------------------------------------

export async function createCompletionModelAction(input: unknown) {
  const { providerCredentialId, ...rest } = CompletionModelCreateSchema.parse(input);
  const provider = await providerRefFromId(providerCredentialId);
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    upsertCompletionModel(spec, { provider, ...rest }),
  );
  revalidateProviders();
  return res;
}

export async function updateCompletionModelAction(id: string, input: unknown) {
  const authz = await authzFromSession();
  const ref = await modelRefFromId(await listCompletionModelsCommand(authz), id);
  const patch = CompletionModelUpdateSchema.parse(input);
  const res = await stageWorkingDraftCommand(authz, (spec) =>
    updateCompletionModelInSpec(spec, ref, patch),
  );
  revalidateProviders();
  return res;
}

export async function deleteCompletionModelAction(id: string) {
  const authz = await authzFromSession();
  const ref = await modelRefFromId(await listCompletionModelsCommand(authz), id);
  const res = await stageWorkingDraftCommand(authz, (spec) => removeCompletionModel(spec, ref));
  revalidateProviders();
  return res;
}

export async function setCompletionModelDefaultAction(id: string) {
  const authz = await authzFromSession();
  const ref = await modelRefFromId(await listCompletionModelsCommand(authz), id);
  const res = await stageWorkingDraftCommand(authz, (spec) => setCompletionModelDefault(spec, ref));
  revalidateProviders();
  return res;
}

export async function setCompletionModelHelperDefaultAction(id: string) {
  const authz = await authzFromSession();
  const ref = await modelRefFromId(await listCompletionModelsCommand(authz), id);
  const res = await stageWorkingDraftCommand(authz, (spec) =>
    setCompletionModelHelperDefault(spec, ref),
  );
  revalidateProviders();
  return res;
}

// --- rerank models (staged) -----------------------------------------------

export async function createRerankModelAction(input: unknown) {
  const { providerCredentialId, ...rest } = RerankModelCreateSchema.parse(input);
  const provider = await providerRefFromId(providerCredentialId);
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    upsertRerankModel(spec, { provider, ...rest }),
  );
  revalidateProviders();
  return res;
}

export async function updateRerankModelAction(id: string, input: unknown) {
  const authz = await authzFromSession();
  const ref = await modelRefFromId(await listRerankModelsCommand(authz), id);
  const patch = RerankModelUpdateSchema.parse(input);
  const res = await stageWorkingDraftCommand(authz, (spec) =>
    updateRerankModelInSpec(spec, ref, patch),
  );
  revalidateProviders();
  return res;
}

export async function deleteRerankModelAction(id: string) {
  const authz = await authzFromSession();
  const ref = await modelRefFromId(await listRerankModelsCommand(authz), id);
  const res = await stageWorkingDraftCommand(authz, (spec) => removeRerankModel(spec, ref));
  revalidateProviders();
  return res;
}

export async function setRerankModelDefaultAction(id: string) {
  const authz = await authzFromSession();
  const ref = await modelRefFromId(await listRerankModelsCommand(authz), id);
  const res = await stageWorkingDraftCommand(authz, (spec) => setRerankModelDefault(spec, ref));
  revalidateProviders();
  return res;
}

// --- transcription models (staged) ----------------------------------------

export async function createTranscriptionModelAction(input: unknown) {
  const { providerCredentialId, ...rest } = TranscriptionModelCreateSchema.parse(input);
  const provider = await providerRefFromId(providerCredentialId);
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    upsertTranscriptionModel(spec, { provider, ...rest }),
  );
  revalidateProviders();
  return res;
}

export async function updateTranscriptionModelAction(id: string, input: unknown) {
  const authz = await authzFromSession();
  const ref = await modelRefFromId(await listTranscriptionModelsCommand(authz), id);
  const patch = TranscriptionModelUpdateSchema.parse(input);
  const res = await stageWorkingDraftCommand(authz, (spec) =>
    updateTranscriptionModelInSpec(spec, ref, patch),
  );
  revalidateProviders();
  return res;
}

export async function deleteTranscriptionModelAction(id: string) {
  const authz = await authzFromSession();
  const ref = await modelRefFromId(await listTranscriptionModelsCommand(authz), id);
  const res = await stageWorkingDraftCommand(authz, (spec) => removeTranscriptionModel(spec, ref));
  revalidateProviders();
  return res;
}

export async function setTranscriptionModelDefaultAction(id: string) {
  const authz = await authzFromSession();
  const ref = await modelRefFromId(await listTranscriptionModelsCommand(authz), id);
  const res = await stageWorkingDraftCommand(authz, (spec) =>
    setTranscriptionModelDefault(spec, ref),
  );
  revalidateProviders();
  return res;
}

// --- model migrations (runtime, not config — stay direct) ------------------

export async function listModelMigrationsAction() {
  return listModelMigrationsCommand(await authzFromSession());
}

export async function getModelMigrationProgressAction(migrationId: string) {
  return getModelMigrationProgressCommand(await authzFromSession(), migrationId);
}

export async function startModelMigrationAction(fromModelId: string, toModelId: string) {
  const result = await startModelMigrationCommand(await authzFromSession(), fromModelId, toModelId);
  revalidatePath("/providers");
  return result;
}

export async function rollbackModelMigrationAction(migrationId: string) {
  const result = await rollbackModelMigrationCommand(await authzFromSession(), migrationId);
  revalidatePath("/providers");
  revalidatePath("/");
  return result;
}

export async function cleanupModelMigrationAction(migrationId: string) {
  const result = await cleanupModelMigrationCommand(await authzFromSession(), migrationId);
  revalidatePath("/providers");
  return result;
}

export async function discardModelMigrationAction(migrationId: string) {
  const result = await discardModelMigrationCommand(await authzFromSession(), migrationId);
  revalidatePath("/providers");
  revalidatePath("/usage");
  return result;
}
