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
  updateEmbeddingModel,
} from "@/lib/providers/embedding-models";
import {
  createCompletionModel,
  deleteCompletionModel,
  listCompletionModels,
  updateCompletionModel,
} from "@/lib/providers/completion-models";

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
  const row = await createProviderCredential(parsed);
  revalidatePath("/providers");
  return row;
}

export async function deleteProviderCredentialAction(id: string) {
  await requireSession();
  const found = await deleteProviderCredential(id);
  revalidatePath("/providers");
  return { found };
}

export async function createEmbeddingModelAction(input: unknown) {
  await requireSession();
  const parsed = EmbeddingModelCreateSchema.parse(input);
  const row = await createEmbeddingModel(parsed);
  revalidatePath("/providers");
  revalidatePath("/");
  return row;
}

export async function updateEmbeddingModelAction(id: string, input: unknown) {
  await requireSession();
  const parsed = EmbeddingModelUpdateSchema.parse(input);
  const updated = await updateEmbeddingModel(id, parsed);
  if (!updated) throw new Error(`embedding_model ${id} not found`);
  revalidatePath("/providers");
  revalidatePath("/");
  return updated;
}

export async function listCompletionModelsAction() {
  await requireSession();
  return listCompletionModels();
}

export async function createCompletionModelAction(input: unknown) {
  await requireSession();
  const parsed = CompletionModelCreateSchema.parse(input);
  const row = await createCompletionModel(parsed);
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return row;
}

export async function updateCompletionModelAction(id: string, input: unknown) {
  await requireSession();
  const parsed = CompletionModelUpdateSchema.parse(input);
  const updated = await updateCompletionModel(id, parsed);
  if (!updated) throw new Error(`completion_model ${id} not found`);
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return updated;
}

export async function deleteCompletionModelAction(id: string) {
  await requireSession();
  const result = await deleteCompletionModel(id);
  revalidatePath("/providers");
  revalidatePath("/mcp-servers");
  return result;
}
