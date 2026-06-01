"use server";

import { revalidatePath } from "next/cache";
import { requireCan } from "@/lib/auth/authz";
import { ProviderCredentialCreateSchema } from "@/lib/schemas/provider-credential";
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
  createProviderCredential,
  deleteProviderCredential,
  listProviderCredentials,
} from "@/lib/providers/credentials";
import {
  createEmbeddingModel,
  deleteEmbeddingModel,
  listEmbeddingModels,
  setEmbeddingModelDefault,
  updateEmbeddingModel,
} from "@/lib/providers/embedding-models";
import {
  createCompletionModel,
  deleteCompletionModel,
  listCompletionModels,
  setCompletionModelDefault,
  setCompletionModelHelperDefault,
  updateCompletionModel,
} from "@/lib/providers/completion-models";
import {
  createRerankModel,
  deleteRerankModel,
  listRerankModels,
  setRerankModelDefault,
  updateRerankModel,
} from "@/lib/providers/rerank-models";
import {
  createTranscriptionModel,
  deleteTranscriptionModel,
  listTranscriptionModels,
  setTranscriptionModelDefault,
  updateTranscriptionModel,
} from "@/lib/providers/transcription-models";
import {
  cleanupMigration,
  getMigrationProgress,
  listModelMigrations,
  rollbackMigration,
  startModelMigration,
} from "@/lib/migrate/orchestrate";
import { withAudit } from "@/lib/audit/audited";

export async function listProviderCredentialsAction() {
  await requireCan("manage", "Provider");
  return listProviderCredentials();
}

export async function listEmbeddingModelsAction() {
  await requireCan("manage", "Provider");
  return listEmbeddingModels();
}

export async function createProviderCredentialAction(input: unknown) {
  await requireCan("manage", "Provider");
  const parsed = ProviderCredentialCreateSchema.parse(input);
  return withAudit(
    {
      action: "admin.provider.create",
      targetType: "provider_credential",
      // `parsed.apiKey` is redacted by the audit layer's key-based pass.
      params: parsed,
    },
    async () => {
      const row = await createProviderCredential(parsed);
      revalidatePath("/providers");
      return row;
    },
  );
}

export async function deleteProviderCredentialAction(id: string) {
  await requireCan("manage", "Provider");
  return withAudit(
    {
      action: "admin.provider.delete",
      targetType: "provider_credential",
      targetId: id,
      params: { id },
    },
    async () => {
      const result = await deleteProviderCredential(id);
      if (!result.deleted) {
        if (result.reason === "not_found") {
          throw new Error(`provider_credential ${id} not found`);
        }
        const parts: string[] = [];
        if (result.usage.embeddingModelCount > 0)
          parts.push(
            `${result.usage.embeddingModelCount} embedding model${
              result.usage.embeddingModelCount === 1 ? "" : "s"
            }`,
          );
        if (result.usage.completionModelCount > 0)
          parts.push(
            `${result.usage.completionModelCount} chat model${
              result.usage.completionModelCount === 1 ? "" : "s"
            }`,
          );
        if (result.usage.rerankModelCount > 0)
          parts.push(
            `${result.usage.rerankModelCount} rerank model${
              result.usage.rerankModelCount === 1 ? "" : "s"
            }`,
          );
        if (result.usage.transcriptionModelCount > 0)
          parts.push(
            `${result.usage.transcriptionModelCount} transcription model${
              result.usage.transcriptionModelCount === 1 ? "" : "s"
            }`,
          );
        throw new Error(`Provider has ${parts.join(" and ")} registered — delete those first.`);
      }
      revalidatePath("/providers");
      return result;
    },
  );
}

export async function createEmbeddingModelAction(input: unknown) {
  await requireCan("manage", "Provider");
  const parsed = EmbeddingModelCreateSchema.parse(input);
  return withAudit(
    {
      action: "admin.model.create",
      targetType: "embedding_model",
      params: { kind: "embedding", ...parsed },
    },
    async () => {
      const row = await createEmbeddingModel(parsed);
      revalidatePath("/providers");
      revalidatePath("/");
      return row;
    },
  );
}

export async function updateEmbeddingModelAction(id: string, input: unknown) {
  await requireCan("manage", "Provider");
  const parsed = EmbeddingModelUpdateSchema.parse(input);
  return withAudit(
    {
      action: "admin.model.update",
      targetType: "embedding_model",
      targetId: id,
      params: { kind: "embedding", ...parsed },
    },
    async () => {
      const updated = await updateEmbeddingModel(id, parsed);
      if (!updated) throw new Error(`embedding_model ${id} not found`);
      revalidatePath("/providers");
      revalidatePath("/");
      return updated;
    },
  );
}

export async function listCompletionModelsAction() {
  await requireCan("manage", "Provider");
  return listCompletionModels();
}

export async function createCompletionModelAction(input: unknown) {
  await requireCan("manage", "Provider");
  const parsed = CompletionModelCreateSchema.parse(input);
  return withAudit(
    {
      action: "admin.model.create",
      targetType: "completion_model",
      params: { kind: "completion", ...parsed },
    },
    async () => {
      const row = await createCompletionModel(parsed);
      revalidatePath("/providers");
      revalidatePath("/mcp-servers");
      return row;
    },
  );
}

export async function updateCompletionModelAction(id: string, input: unknown) {
  await requireCan("manage", "Provider");
  const parsed = CompletionModelUpdateSchema.parse(input);
  return withAudit(
    {
      action: "admin.model.update",
      targetType: "completion_model",
      targetId: id,
      params: { kind: "completion", ...parsed },
    },
    async () => {
      const updated = await updateCompletionModel(id, parsed);
      if (!updated) throw new Error(`completion_model ${id} not found`);
      revalidatePath("/providers");
      revalidatePath("/mcp-servers");
      return updated;
    },
  );
}

export async function deleteCompletionModelAction(id: string) {
  await requireCan("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.delete",
      targetType: "completion_model",
      targetId: id,
      params: { kind: "completion", id },
    },
    async () => {
      const result = await deleteCompletionModel(id);
      if (!result.deleted) {
        if (result.reason === "not_found") {
          throw new Error(`completion_model ${id} not found`);
        }
        throw new Error(
          `Chat model is in use by ${result.usage.toolCount} MCP tool${
            result.usage.toolCount === 1 ? "" : "s"
          } — remove or reconfigure the tool${
            result.usage.toolCount === 1 ? "" : "s"
          } before deleting.`,
        );
      }
      revalidatePath("/providers");
      revalidatePath("/mcp-servers");
      return result;
    },
  );
}

export async function deleteEmbeddingModelAction(id: string) {
  await requireCan("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.delete",
      targetType: "embedding_model",
      targetId: id,
      params: { kind: "embedding", id },
    },
    async () => {
      const result = await deleteEmbeddingModel(id);
      if (!result.deleted) {
        if (result.reason === "not_found") {
          throw new Error(`embedding_model ${id} not found`);
        }
        const parts: string[] = [];
        const { collectionCount, uploadedFileCount, toolCount } = result.usage;
        if (collectionCount > 0)
          parts.push(`${collectionCount} collection${collectionCount === 1 ? "" : "s"}`);
        if (uploadedFileCount > 0)
          parts.push(`${uploadedFileCount} uploaded file${uploadedFileCount === 1 ? "" : "s"}`);
        if (toolCount > 0) parts.push(`${toolCount} MCP tool${toolCount === 1 ? "" : "s"}`);
        throw new Error(
          `Embedding model is in use by ${parts.join(", ")} — move or re-embed those resources before deleting.`,
        );
      }
      revalidatePath("/providers");
      revalidatePath("/");
      revalidatePath("/mcp-servers");
      return result;
    },
  );
}

export async function setEmbeddingModelDefaultAction(id: string) {
  await requireCan("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.set_default",
      targetType: "embedding_model",
      targetId: id,
      params: { kind: "embedding", id },
    },
    async () => {
      const updated = await setEmbeddingModelDefault(id);
      if (!updated) throw new Error(`embedding_model ${id} not found`);
      revalidatePath("/providers");
      revalidatePath("/");
      return updated;
    },
  );
}

// ---------------------------------------------------------------------------
// Embedding-model migration (retire model A → model B)
// ---------------------------------------------------------------------------

export async function listModelMigrationsAction() {
  await requireCan("manage", "Provider");
  return listModelMigrations();
}

export async function getModelMigrationProgressAction(migrationId: string) {
  await requireCan("manage", "Provider");
  return getMigrationProgress(migrationId);
}

export async function startModelMigrationAction(fromModelId: string, toModelId: string) {
  await requireCan("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.migrate.start",
      targetType: "embedding_model",
      targetId: fromModelId,
      params: { kind: "embedding", fromModelId, toModelId },
    },
    async () => {
      const result = await startModelMigration(fromModelId, toModelId);
      revalidatePath("/providers");
      return result;
    },
  );
}

export async function rollbackModelMigrationAction(migrationId: string) {
  await requireCan("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.migrate.rollback",
      targetType: "model_migration",
      targetId: migrationId,
      params: { migrationId },
    },
    async () => {
      await rollbackMigration(migrationId);
      revalidatePath("/providers");
      revalidatePath("/");
      return { ok: true };
    },
  );
}

export async function cleanupModelMigrationAction(migrationId: string) {
  await requireCan("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.migrate.cleanup",
      targetType: "model_migration",
      targetId: migrationId,
      params: { migrationId },
    },
    async () => {
      await cleanupMigration(migrationId);
      revalidatePath("/providers");
      return { ok: true };
    },
  );
}

export async function setCompletionModelDefaultAction(id: string) {
  await requireCan("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.set_default",
      targetType: "completion_model",
      targetId: id,
      params: { kind: "completion", id },
    },
    async () => {
      const updated = await setCompletionModelDefault(id);
      if (!updated) throw new Error(`completion_model ${id} not found`);
      revalidatePath("/providers");
      revalidatePath("/mcp-servers");
      return updated;
    },
  );
}

export async function setCompletionModelHelperDefaultAction(id: string) {
  await requireCan("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.set_default",
      targetType: "completion_model",
      targetId: id,
      params: { kind: "completion-helper", id },
    },
    async () => {
      const updated = await setCompletionModelHelperDefault(id);
      if (!updated) throw new Error(`completion_model ${id} not found`);
      revalidatePath("/providers");
      revalidatePath("/mcp-servers");
      return updated;
    },
  );
}

// ---------------------------------------------------------------------------
// Rerank models
// ---------------------------------------------------------------------------

export async function listRerankModelsAction() {
  await requireCan("manage", "Provider");
  return listRerankModels();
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
  await requireCan("manage", "Provider");
  const [completions, reranks] = await Promise.all([listCompletionModels(), listRerankModels()]);
  return {
    hasCompletionModel: completions.length > 0,
    hasRerankModel: reranks.length > 0,
  };
}

export async function createRerankModelAction(input: unknown) {
  await requireCan("manage", "Provider");
  const parsed = RerankModelCreateSchema.parse(input);
  return withAudit(
    {
      action: "admin.model.create",
      targetType: "rerank_model",
      params: { kind: "rerank", ...parsed },
    },
    async () => {
      const row = await createRerankModel(parsed);
      revalidatePath("/providers");
      revalidatePath("/mcp-servers");
      return row;
    },
  );
}

export async function updateRerankModelAction(id: string, input: unknown) {
  await requireCan("manage", "Provider");
  const parsed = RerankModelUpdateSchema.parse(input);
  return withAudit(
    {
      action: "admin.model.update",
      targetType: "rerank_model",
      targetId: id,
      params: { kind: "rerank", ...parsed },
    },
    async () => {
      const updated = await updateRerankModel(id, parsed);
      if (!updated) throw new Error(`rerank_model ${id} not found`);
      revalidatePath("/providers");
      revalidatePath("/mcp-servers");
      return updated;
    },
  );
}

export async function deleteRerankModelAction(id: string) {
  await requireCan("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.delete",
      targetType: "rerank_model",
      targetId: id,
      params: { kind: "rerank", id },
    },
    async () => {
      const result = await deleteRerankModel(id);
      if (!result.deleted) {
        if (result.reason === "not_found") {
          throw new Error(`rerank_model ${id} not found`);
        }
        throw new Error(
          `Rerank model is in use by ${result.usage.toolCount} MCP tool${
            result.usage.toolCount === 1 ? "" : "s"
          } — remove or reconfigure the tool${
            result.usage.toolCount === 1 ? "" : "s"
          } before deleting.`,
        );
      }
      revalidatePath("/providers");
      revalidatePath("/mcp-servers");
      return result;
    },
  );
}

export async function setRerankModelDefaultAction(id: string) {
  await requireCan("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.set_default",
      targetType: "rerank_model",
      targetId: id,
      params: { kind: "rerank", id },
    },
    async () => {
      const updated = await setRerankModelDefault(id);
      if (!updated) throw new Error(`rerank_model ${id} not found`);
      revalidatePath("/providers");
      revalidatePath("/mcp-servers");
      return updated;
    },
  );
}

// ---------------------------------------------------------------------------
// Transcription models
// ---------------------------------------------------------------------------

export async function listTranscriptionModelsAction() {
  await requireCan("manage", "Provider");
  return listTranscriptionModels();
}

export async function createTranscriptionModelAction(input: unknown) {
  await requireCan("manage", "Provider");
  const parsed = TranscriptionModelCreateSchema.parse(input);
  return withAudit(
    {
      action: "admin.model.create",
      targetType: "transcription_model",
      params: { kind: "transcription", ...parsed },
    },
    async () => {
      const row = await createTranscriptionModel(parsed);
      revalidatePath("/providers");
      revalidatePath("/mcp-servers");
      return row;
    },
  );
}

export async function updateTranscriptionModelAction(id: string, input: unknown) {
  await requireCan("manage", "Provider");
  const parsed = TranscriptionModelUpdateSchema.parse(input);
  return withAudit(
    {
      action: "admin.model.update",
      targetType: "transcription_model",
      targetId: id,
      params: { kind: "transcription", ...parsed },
    },
    async () => {
      const updated = await updateTranscriptionModel(id, parsed);
      if (!updated) throw new Error(`transcription_model ${id} not found`);
      revalidatePath("/providers");
      revalidatePath("/mcp-servers");
      return updated;
    },
  );
}

export async function deleteTranscriptionModelAction(id: string) {
  await requireCan("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.delete",
      targetType: "transcription_model",
      targetId: id,
      params: { kind: "transcription", id },
    },
    async () => {
      const result = await deleteTranscriptionModel(id);
      if (!result.deleted) {
        throw new Error(`transcription_model ${id} not found`);
      }
      revalidatePath("/providers");
      revalidatePath("/mcp-servers");
      return result;
    },
  );
}

export async function setTranscriptionModelDefaultAction(id: string) {
  await requireCan("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.set_default",
      targetType: "transcription_model",
      targetId: id,
      params: { kind: "transcription", id },
    },
    async () => {
      const updated = await setTranscriptionModelDefault(id);
      if (!updated) throw new Error(`transcription_model ${id} not found`);
      revalidatePath("/providers");
      revalidatePath("/mcp-servers");
      return updated;
    },
  );
}
