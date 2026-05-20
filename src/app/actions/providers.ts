"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth/session";
import { ProviderCredentialCreateSchema } from "@/lib/schemas/provider-credential";
import {
  EmbeddingModelCreateSchema,
  EmbeddingModelUpdateSchema,
} from "@/lib/schemas/embedding-model";
import {
  CompletionModelCreateSchema,
  CompletionModelUpdateSchema,
} from "@/lib/schemas/completion-model";
import {
  createProviderCredential,
  deleteProviderCredential,
  listProviderCredentials,
} from "@/lib/providers/credentials";
import {
  createEmbeddingModel,
  listEmbeddingModels,
  setEmbeddingModelDefault,
  updateEmbeddingModel,
} from "@/lib/providers/embedding-models";
import {
  createCompletionModel,
  deleteCompletionModel,
  listCompletionModels,
  setCompletionModelDefault,
  updateCompletionModel,
} from "@/lib/providers/completion-models";
import { withAudit } from "@/lib/audit/audited";

export async function listProviderCredentialsAction() {
  await requireSession();
  return listProviderCredentials();
}

export async function listEmbeddingModelsAction() {
  await requireSession();
  return listEmbeddingModels();
}

export async function createProviderCredentialAction(input: unknown) {
  await requireSession();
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
  await requireSession();
  return withAudit(
    {
      action: "admin.provider.delete",
      targetType: "provider_credential",
      targetId: id,
      params: { id },
    },
    async () => {
      const found = await deleteProviderCredential(id);
      revalidatePath("/providers");
      return { found };
    },
  );
}

export async function createEmbeddingModelAction(input: unknown) {
  await requireSession();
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
  await requireSession();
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
  await requireSession();
  return listCompletionModels();
}

export async function createCompletionModelAction(input: unknown) {
  await requireSession();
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
  await requireSession();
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
  await requireSession();
  return withAudit(
    {
      action: "admin.model.delete",
      targetType: "completion_model",
      targetId: id,
      params: { kind: "completion", id },
    },
    async () => {
      const result = await deleteCompletionModel(id);
      revalidatePath("/providers");
      revalidatePath("/mcp-servers");
      return result;
    },
  );
}

export async function setEmbeddingModelDefaultAction(id: string) {
  await requireSession();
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

export async function setCompletionModelDefaultAction(id: string) {
  await requireSession();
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
