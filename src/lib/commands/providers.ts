/**
 * Provider-credential and model commands — shared controller for
 * `src/app/actions/providers.ts` and the management MCP tools. Covers provider
 * credentials, the four model families (embedding / completion / rerank /
 * transcription), their defaults, and embedding-model migrations. Commands take
 * already-validated input; the dependency-aware delete error messages are
 * preserved verbatim so both view layers surface the same guidance.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type {
  ProviderCredentialCreate,
  ProviderCredentialUpdate,
} from "@/lib/schemas/provider-credential";
import type { EmbeddingModelCreate, EmbeddingModelUpdate } from "@/lib/schemas/embedding-model";
import type { CompletionModelCreate, CompletionModelUpdate } from "@/lib/schemas/completion-model";
import type { RerankModelCreate, RerankModelUpdate } from "@/lib/schemas/rerank-model";
import type {
  TranscriptionModelCreate,
  TranscriptionModelUpdate,
} from "@/lib/schemas/transcription-model";
import {
  createProviderCredential,
  deleteProviderCredential,
  listProviderCredentials,
  updateProviderCredential,
} from "@/lib/providers/credentials";
import { checkStandbyModelCatalog } from "@/lib/providers/provider-catalog";
import {
  createEmbeddingModel,
  deleteEmbeddingModel,
  listEmbeddingModels,
  setEmbeddingModelDefault,
  setEmbeddingModelStandby,
  swapEmbeddingModelProvider,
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
  setTranscriptionModelStandby,
  swapTranscriptionModelProvider,
  updateTranscriptionModel,
} from "@/lib/providers/transcription-models";
import {
  cleanupMigration,
  discardModelMigration,
  getMigrationProgress,
  listModelMigrations,
  rollbackMigration,
  startModelMigration,
} from "@/lib/migrate/orchestrate";
import { actorFields } from "./audit";

function plural(n: number, singular: string): string {
  return `${n} ${singular}${n === 1 ? "" : "s"}`;
}

// ---------------------------------------------------------------------------
// Provider credentials
// ---------------------------------------------------------------------------

export function listProviderCredentialsCommand(authz: AuthzContext) {
  authz.require("manage", "Provider");
  return listProviderCredentials();
}

export function createProviderCredentialCommand(
  authz: AuthzContext,
  input: ProviderCredentialCreate,
) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.provider.create",
      ...actorFields(authz),
      targetType: "provider_credential",
      // `input.apiKey` is redacted by the audit layer's key-based pass.
      params: input,
    },
    () => createProviderCredential(input),
  );
}

export function updateProviderCredentialCommand(
  authz: AuthzContext,
  id: string,
  input: ProviderCredentialUpdate,
) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.provider.update",
      ...actorFields(authz),
      targetType: "provider_credential",
      targetId: id,
      // `input.apiKey` is redacted by the audit layer's key-based pass.
      params: input,
    },
    async () => {
      const updated = await updateProviderCredential(id, input);
      if (!updated) throw new Error(`provider_credential ${id} not found`);
      return updated;
    },
  );
}

export function deleteProviderCredentialCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.provider.delete",
      ...actorFields(authz),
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
          parts.push(plural(result.usage.embeddingModelCount, "embedding model"));
        if (result.usage.completionModelCount > 0)
          parts.push(plural(result.usage.completionModelCount, "chat model"));
        if (result.usage.rerankModelCount > 0)
          parts.push(plural(result.usage.rerankModelCount, "rerank model"));
        if (result.usage.transcriptionModelCount > 0)
          parts.push(plural(result.usage.transcriptionModelCount, "transcription model"));
        throw new Error(`Provider has ${parts.join(" and ")} registered — delete those first.`);
      }
      return result;
    },
  );
}

// ---------------------------------------------------------------------------
// Embedding models
// ---------------------------------------------------------------------------

export function listEmbeddingModelsCommand(authz: AuthzContext) {
  authz.require("manage", "Provider");
  return listEmbeddingModels();
}

export function createEmbeddingModelCommand(authz: AuthzContext, input: EmbeddingModelCreate) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.create",
      ...actorFields(authz),
      targetType: "embedding_model",
      params: { kind: "embedding", ...input },
    },
    () => createEmbeddingModel(input),
  );
}

export function updateEmbeddingModelCommand(
  authz: AuthzContext,
  id: string,
  input: EmbeddingModelUpdate,
) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.update",
      ...actorFields(authz),
      targetType: "embedding_model",
      targetId: id,
      params: { kind: "embedding", ...input },
    },
    async () => {
      const updated = await updateEmbeddingModel(id, input);
      if (!updated) throw new Error(`embedding_model ${id} not found`);
      return updated;
    },
  );
}

export function deleteEmbeddingModelCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.delete",
      ...actorFields(authz),
      targetType: "embedding_model",
      targetId: id,
      params: { kind: "embedding", id },
    },
    async () => {
      const result = await deleteEmbeddingModel(id);
      if (!result.deleted) {
        if (result.reason === "not_found") throw new Error(`embedding_model ${id} not found`);
        const parts: string[] = [];
        const { collectionCount, uploadedFileCount, toolCount } = result.usage;
        if (collectionCount > 0) parts.push(plural(collectionCount, "collection"));
        if (uploadedFileCount > 0) parts.push(plural(uploadedFileCount, "uploaded file"));
        if (toolCount > 0) parts.push(plural(toolCount, "MCP tool"));
        throw new Error(
          `Embedding model is in use by ${parts.join(", ")} — move or re-embed those resources before deleting.`,
        );
      }
      return result;
    },
  );
}

export function setEmbeddingModelDefaultCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.set_default",
      ...actorFields(authz),
      targetType: "embedding_model",
      targetId: id,
      params: { kind: "embedding", id },
    },
    async () => {
      const updated = await setEmbeddingModelDefault(id);
      if (!updated) throw new Error(`embedding_model ${id} not found`);
      return updated;
    },
  );
}

/**
 * Advisory check whether a standby candidate lists the model in its
 * `GET /models` catalog (classifying variant wire ids). Read-only — no
 * audit, mirroring the list commands.
 */
export function checkStandbyModelCatalogCommand(
  authz: AuthzContext,
  standbyProviderCredentialId: string,
  modelName: string,
) {
  authz.require("manage", "Provider");
  return checkStandbyModelCatalog(standbyProviderCredentialId, modelName);
}

/**
 * Set or clear (null) the same-model standby provider. Setting runs the
 * cosine same-weights probe; the measured similarity lands in the audit
 * params so the verification is on the record. `standbyModelName` is the
 * standby's wire id when it differs from the row's.
 */
export function setEmbeddingModelStandbyCommand(
  authz: AuthzContext,
  id: string,
  standbyProviderCredentialId: string | null,
  standbyModelName: string | null = null,
) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.set_standby",
      ...actorFields(authz),
      targetType: "embedding_model",
      targetId: id,
      params: { kind: "embedding", standbyProviderCredentialId, standbyModelName },
    },
    async () => {
      const result = await setEmbeddingModelStandby(
        id,
        standbyProviderCredentialId,
        standbyModelName,
      );
      return {
        model: result.model,
        probe: result.probe
          ? { minSimilarity: result.probe.minSimilarity, dim: result.probe.dimActive }
          : null,
      };
    },
  );
}

/** Exchange active and standby providers (re-probed). Swap back = same call. */
export function swapEmbeddingModelProviderCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.swap_provider",
      ...actorFields(authz),
      targetType: "embedding_model",
      targetId: id,
      params: { kind: "embedding", id },
    },
    async () => {
      const result = await swapEmbeddingModelProvider(id);
      return {
        model: result.model,
        probe: result.probe
          ? { minSimilarity: result.probe.minSimilarity, dim: result.probe.dimActive }
          : null,
      };
    },
  );
}

// ---------------------------------------------------------------------------
// Completion models
// ---------------------------------------------------------------------------

export function listCompletionModelsCommand(authz: AuthzContext) {
  authz.require("manage", "Provider");
  return listCompletionModels();
}

export function createCompletionModelCommand(authz: AuthzContext, input: CompletionModelCreate) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.create",
      ...actorFields(authz),
      targetType: "completion_model",
      params: { kind: "completion", ...input },
    },
    () => createCompletionModel(input),
  );
}

export function updateCompletionModelCommand(
  authz: AuthzContext,
  id: string,
  input: CompletionModelUpdate,
) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.update",
      ...actorFields(authz),
      targetType: "completion_model",
      targetId: id,
      params: { kind: "completion", ...input },
    },
    async () => {
      const updated = await updateCompletionModel(id, input);
      if (!updated) throw new Error(`completion_model ${id} not found`);
      return updated;
    },
  );
}

export function deleteCompletionModelCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.delete",
      ...actorFields(authz),
      targetType: "completion_model",
      targetId: id,
      params: { kind: "completion", id },
    },
    async () => {
      const result = await deleteCompletionModel(id);
      if (!result.deleted) {
        if (result.reason === "not_found") throw new Error(`completion_model ${id} not found`);
        throw new Error(
          `Chat model is pinned by ${plural(result.usage.serviceCount, "service")} — change their runtime policy before deleting it.`,
        );
      }
      return result;
    },
  );
}

export function setCompletionModelDefaultCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.set_default",
      ...actorFields(authz),
      targetType: "completion_model",
      targetId: id,
      params: { kind: "completion", id },
    },
    async () => {
      const updated = await setCompletionModelDefault(id);
      if (!updated) throw new Error(`completion_model ${id} not found`);
      return updated;
    },
  );
}

export function setCompletionModelHelperDefaultCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.set_default",
      ...actorFields(authz),
      targetType: "completion_model",
      targetId: id,
      params: { kind: "completion-helper", id },
    },
    async () => {
      const updated = await setCompletionModelHelperDefault(id);
      if (!updated) throw new Error(`completion_model ${id} not found`);
      return updated;
    },
  );
}

// ---------------------------------------------------------------------------
// Rerank models
// ---------------------------------------------------------------------------

export function listRerankModelsCommand(authz: AuthzContext) {
  authz.require("manage", "Provider");
  return listRerankModels();
}

export async function modelAvailabilityCommand(
  authz: AuthzContext,
): Promise<{ hasCompletionModel: boolean; hasRerankModel: boolean }> {
  authz.require("manage", "Provider");
  const [completions, reranks] = await Promise.all([listCompletionModels(), listRerankModels()]);
  return { hasCompletionModel: completions.length > 0, hasRerankModel: reranks.length > 0 };
}

export function createRerankModelCommand(authz: AuthzContext, input: RerankModelCreate) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.create",
      ...actorFields(authz),
      targetType: "rerank_model",
      params: { kind: "rerank", ...input },
    },
    () => createRerankModel(input),
  );
}

export function updateRerankModelCommand(
  authz: AuthzContext,
  id: string,
  input: RerankModelUpdate,
) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.update",
      ...actorFields(authz),
      targetType: "rerank_model",
      targetId: id,
      params: { kind: "rerank", ...input },
    },
    async () => {
      const updated = await updateRerankModel(id, input);
      if (!updated) throw new Error(`rerank_model ${id} not found`);
      return updated;
    },
  );
}

export function deleteRerankModelCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.delete",
      ...actorFields(authz),
      targetType: "rerank_model",
      targetId: id,
      params: { kind: "rerank", id },
    },
    async () => {
      const result = await deleteRerankModel(id);
      if (!result.deleted) {
        if (result.reason === "not_found") throw new Error(`rerank_model ${id} not found`);
        throw new Error(
          `Rerank model is pinned by ${plural(result.usage.serviceCount, "service")} — change their runtime policy before deleting it.`,
        );
      }
      return result;
    },
  );
}

export function setRerankModelDefaultCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.set_default",
      ...actorFields(authz),
      targetType: "rerank_model",
      targetId: id,
      params: { kind: "rerank", id },
    },
    async () => {
      const updated = await setRerankModelDefault(id);
      if (!updated) throw new Error(`rerank_model ${id} not found`);
      return updated;
    },
  );
}

// ---------------------------------------------------------------------------
// Transcription models
// ---------------------------------------------------------------------------

export function listTranscriptionModelsCommand(authz: AuthzContext) {
  authz.require("manage", "Provider");
  return listTranscriptionModels();
}

export function createTranscriptionModelCommand(
  authz: AuthzContext,
  input: TranscriptionModelCreate,
) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.create",
      ...actorFields(authz),
      targetType: "transcription_model",
      params: { kind: "transcription", ...input },
    },
    () => createTranscriptionModel(input),
  );
}

export function updateTranscriptionModelCommand(
  authz: AuthzContext,
  id: string,
  input: TranscriptionModelUpdate,
) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.update",
      ...actorFields(authz),
      targetType: "transcription_model",
      targetId: id,
      params: { kind: "transcription", ...input },
    },
    async () => {
      const updated = await updateTranscriptionModel(id, input);
      if (!updated) throw new Error(`transcription_model ${id} not found`);
      return updated;
    },
  );
}

export function deleteTranscriptionModelCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.delete",
      ...actorFields(authz),
      targetType: "transcription_model",
      targetId: id,
      params: { kind: "transcription", id },
    },
    async () => {
      const result = await deleteTranscriptionModel(id);
      if (!result.deleted) {
        if (result.reason === "not_found") throw new Error(`transcription_model ${id} not found`);
        throw new Error(
          `Transcription model is pinned by ${plural(result.usage.serviceCount, "service")} — change their runtime policy before deleting it.`,
        );
      }
      return result;
    },
  );
}

export function setTranscriptionModelDefaultCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.set_default",
      ...actorFields(authz),
      targetType: "transcription_model",
      targetId: id,
      params: { kind: "transcription", id },
    },
    async () => {
      const updated = await setTranscriptionModelDefault(id);
      if (!updated) throw new Error(`transcription_model ${id} not found`);
      return updated;
    },
  );
}

/** Set or clear (null) the standby provider. No weight probe (see service). */
export function setTranscriptionModelStandbyCommand(
  authz: AuthzContext,
  id: string,
  standbyProviderCredentialId: string | null,
  standbyModelName: string | null = null,
) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.set_standby",
      ...actorFields(authz),
      targetType: "transcription_model",
      targetId: id,
      params: { kind: "transcription", standbyProviderCredentialId, standbyModelName },
    },
    () => setTranscriptionModelStandby(id, standbyProviderCredentialId, standbyModelName),
  );
}

/** Exchange active and standby providers. Swap back = same call. */
export function swapTranscriptionModelProviderCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.swap_provider",
      ...actorFields(authz),
      targetType: "transcription_model",
      targetId: id,
      params: { kind: "transcription", id },
    },
    () => swapTranscriptionModelProvider(id),
  );
}

// ---------------------------------------------------------------------------
// Embedding-model migration (retire model A → model B)
// ---------------------------------------------------------------------------

export function listModelMigrationsCommand(authz: AuthzContext) {
  authz.require("manage", "Provider");
  return listModelMigrations();
}

export function getModelMigrationProgressCommand(authz: AuthzContext, migrationId: string) {
  authz.require("manage", "Provider");
  return getMigrationProgress(migrationId);
}

export function startModelMigrationCommand(
  authz: AuthzContext,
  fromModelId: string,
  toModelId: string,
) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.migrate.start",
      ...actorFields(authz),
      targetType: "embedding_model",
      targetId: fromModelId,
      params: { kind: "embedding", fromModelId, toModelId },
    },
    () => startModelMigration(fromModelId, toModelId),
  );
}

export function rollbackModelMigrationCommand(authz: AuthzContext, migrationId: string) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.migrate.rollback",
      ...actorFields(authz),
      targetType: "model_migration",
      targetId: migrationId,
      params: { migrationId },
    },
    async () => {
      await rollbackMigration(migrationId);
      return { ok: true };
    },
  );
}

export function cleanupModelMigrationCommand(authz: AuthzContext, migrationId: string) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.migrate.cleanup",
      ...actorFields(authz),
      targetType: "model_migration",
      targetId: migrationId,
      params: { migrationId },
    },
    async () => {
      await cleanupMigration(migrationId);
      return { ok: true };
    },
  );
}

export function discardModelMigrationCommand(authz: AuthzContext, migrationId: string) {
  authz.require("manage", "Provider");
  return withAudit(
    {
      action: "admin.model.migrate.discard",
      ...actorFields(authz),
      targetType: "model_migration",
      targetId: migrationId,
      params: { migrationId },
    },
    async () => {
      await discardModelMigration(migrationId);
      return { ok: true };
    },
  );
}
