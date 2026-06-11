"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  ProviderCredentialCreateSchema,
  ProviderCredentialUpdateSchema,
} from "@/lib/schemas/provider-credential";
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
  checkStandbyModelCatalogCommand,
  cleanupModelMigrationCommand,
  discardModelMigrationCommand,
  createCompletionModelCommand,
  createEmbeddingModelCommand,
  createProviderCredentialCommand,
  createRerankModelCommand,
  createTranscriptionModelCommand,
  deleteCompletionModelCommand,
  deleteEmbeddingModelCommand,
  deleteProviderCredentialCommand,
  deleteRerankModelCommand,
  deleteTranscriptionModelCommand,
  getModelMigrationProgressCommand,
  listCompletionModelsCommand,
  listEmbeddingModelsCommand,
  listModelMigrationsCommand,
  listProviderCredentialsCommand,
  listRerankModelsCommand,
  listTranscriptionModelsCommand,
  modelAvailabilityCommand,
  rollbackModelMigrationCommand,
  setCompletionModelDefaultCommand,
  setCompletionModelHelperDefaultCommand,
  setEmbeddingModelDefaultCommand,
  setEmbeddingModelStandbyCommand,
  setRerankModelDefaultCommand,
  setTranscriptionModelDefaultCommand,
  setTranscriptionModelStandbyCommand,
  startModelMigrationCommand,
  swapEmbeddingModelProviderCommand,
  swapTranscriptionModelProviderCommand,
  updateCompletionModelCommand,
  updateEmbeddingModelCommand,
  updateProviderCredentialCommand,
  updateRerankModelCommand,
  updateTranscriptionModelCommand,
} from "@/lib/commands/providers";

export async function listProviderCredentialsAction() {
  return listProviderCredentialsCommand(await authzFromSession());
}

export async function listEmbeddingModelsAction() {
  return listEmbeddingModelsCommand(await authzFromSession());
}

export async function createProviderCredentialAction(input: unknown) {
  const row = await createProviderCredentialCommand(
    await authzFromSession(),
    ProviderCredentialCreateSchema.parse(input),
  );
  revalidatePath("/providers");
  return row;
}

export async function updateProviderCredentialAction(id: string, input: unknown) {
  const row = await updateProviderCredentialCommand(
    await authzFromSession(),
    id,
    ProviderCredentialUpdateSchema.parse(input),
  );
  revalidatePath("/providers");
  return row;
}

export async function deleteProviderCredentialAction(id: string) {
  const result = await deleteProviderCredentialCommand(await authzFromSession(), id);
  revalidatePath("/providers");
  return result;
}

export async function createEmbeddingModelAction(input: unknown) {
  const row = await createEmbeddingModelCommand(
    await authzFromSession(),
    EmbeddingModelCreateSchema.parse(input),
  );
  revalidatePath("/providers");
  revalidatePath("/");
  return row;
}

export async function updateEmbeddingModelAction(id: string, input: unknown) {
  const updated = await updateEmbeddingModelCommand(
    await authzFromSession(),
    id,
    EmbeddingModelUpdateSchema.parse(input),
  );
  revalidatePath("/providers");
  revalidatePath("/");
  return updated;
}

export async function listCompletionModelsAction() {
  return listCompletionModelsCommand(await authzFromSession());
}

export async function createCompletionModelAction(input: unknown) {
  const row = await createCompletionModelCommand(
    await authzFromSession(),
    CompletionModelCreateSchema.parse(input),
  );
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return row;
}

export async function updateCompletionModelAction(id: string, input: unknown) {
  const updated = await updateCompletionModelCommand(
    await authzFromSession(),
    id,
    CompletionModelUpdateSchema.parse(input),
  );
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return updated;
}

export async function deleteCompletionModelAction(id: string) {
  const result = await deleteCompletionModelCommand(await authzFromSession(), id);
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return result;
}

export async function deleteEmbeddingModelAction(id: string) {
  const result = await deleteEmbeddingModelCommand(await authzFromSession(), id);
  revalidatePath("/providers");
  revalidatePath("/");
  revalidatePath("/mcp-servers");
  return result;
}

export async function setEmbeddingModelDefaultAction(id: string) {
  const updated = await setEmbeddingModelDefaultCommand(await authzFromSession(), id);
  revalidatePath("/providers");
  revalidatePath("/");
  return updated;
}

export async function setEmbeddingModelStandbyAction(
  id: string,
  standbyProviderCredentialId: string | null,
  standbyModelName: string | null = null,
) {
  const result = await setEmbeddingModelStandbyCommand(
    await authzFromSession(),
    id,
    standbyProviderCredentialId,
    standbyModelName,
  );
  revalidatePath("/providers");
  return result;
}

/**
 * Advisory standby-picker check: does the candidate credential's models
 * catalog list this model, and under which wire id? Read-only — no
 * revalidate.
 */
export async function checkStandbyModelCatalogAction(
  standbyProviderCredentialId: string,
  modelName: string,
) {
  return checkStandbyModelCatalogCommand(
    await authzFromSession(),
    standbyProviderCredentialId,
    modelName,
  );
}

export async function swapEmbeddingModelProviderAction(id: string) {
  const result = await swapEmbeddingModelProviderCommand(await authzFromSession(), id);
  revalidatePath("/providers");
  return result;
}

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

export async function setCompletionModelDefaultAction(id: string) {
  const updated = await setCompletionModelDefaultCommand(await authzFromSession(), id);
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return updated;
}

export async function setCompletionModelHelperDefaultAction(id: string) {
  const updated = await setCompletionModelHelperDefaultCommand(await authzFromSession(), id);
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return updated;
}

export async function listRerankModelsAction() {
  return listRerankModelsCommand(await authzFromSession());
}

/**
 * Lightweight presence check used by the template UI to gate the
 * `deep_retrieve` toggle: it needs a judge (completion) model and a rerank
 * model registered before it can be enabled. Returned as booleans so callers
 * don't pull whole model lists just to count them.
 */
export async function getModelAvailabilityAction(): Promise<{
  hasCompletionModel: boolean;
  hasRerankModel: boolean;
}> {
  return modelAvailabilityCommand(await authzFromSession());
}

export async function createRerankModelAction(input: unknown) {
  const row = await createRerankModelCommand(
    await authzFromSession(),
    RerankModelCreateSchema.parse(input),
  );
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return row;
}

export async function updateRerankModelAction(id: string, input: unknown) {
  const updated = await updateRerankModelCommand(
    await authzFromSession(),
    id,
    RerankModelUpdateSchema.parse(input),
  );
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return updated;
}

export async function deleteRerankModelAction(id: string) {
  const result = await deleteRerankModelCommand(await authzFromSession(), id);
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return result;
}

export async function setRerankModelDefaultAction(id: string) {
  const updated = await setRerankModelDefaultCommand(await authzFromSession(), id);
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return updated;
}

export async function listTranscriptionModelsAction() {
  return listTranscriptionModelsCommand(await authzFromSession());
}

export async function createTranscriptionModelAction(input: unknown) {
  const row = await createTranscriptionModelCommand(
    await authzFromSession(),
    TranscriptionModelCreateSchema.parse(input),
  );
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return row;
}

export async function updateTranscriptionModelAction(id: string, input: unknown) {
  const updated = await updateTranscriptionModelCommand(
    await authzFromSession(),
    id,
    TranscriptionModelUpdateSchema.parse(input),
  );
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return updated;
}

export async function deleteTranscriptionModelAction(id: string) {
  const result = await deleteTranscriptionModelCommand(await authzFromSession(), id);
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return result;
}

export async function setTranscriptionModelDefaultAction(id: string) {
  const updated = await setTranscriptionModelDefaultCommand(await authzFromSession(), id);
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return updated;
}

export async function setTranscriptionModelStandbyAction(
  id: string,
  standbyProviderCredentialId: string | null,
  standbyModelName: string | null = null,
) {
  const updated = await setTranscriptionModelStandbyCommand(
    await authzFromSession(),
    id,
    standbyProviderCredentialId,
    standbyModelName,
  );
  revalidatePath("/providers");
  return updated;
}

export async function swapTranscriptionModelProviderAction(id: string) {
  const updated = await swapTranscriptionModelProviderCommand(await authzFromSession(), id);
  revalidatePath("/providers");
  return updated;
}
