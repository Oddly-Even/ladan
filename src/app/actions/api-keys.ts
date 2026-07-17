"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authzFromSession } from "@/lib/auth/authz";
import {
  AddApiKeyCollectionsSchema,
  ApiKeyAccessMappingSchema,
  ApiKeyCreateSchema,
  ApiKeyDuplicateSchema,
  ApiKeyGroupingSchema,
  ApiKeyScopeSchema,
  ApiKeyTagsSchema,
  ApiKeyUpdateSchema,
  addApiKeyCollectionsCommand,
  createApiKeyCommand,
  deleteApiKeyCommand,
  duplicateApiKeyCommand,
  getApiKeyDataSourcesCommand,
  listApiKeysCommand,
  loadApiKeyCommand,
  revokeApiKeyCommand,
  rotateApiKeyCommand,
  setApiKeyAccessMappingCommand,
  setApiKeyDataSourcesCommand,
  setApiKeyGroupingCommand,
  setApiKeyScopeCommand,
  setApiKeyTagsCommand,
  updateApiKeyCommand,
} from "@/lib/commands/api-keys";
import { withServiceErrorTranslation } from "@/lib/services/error-i18n";

export async function listApiKeysAction() {
  return listApiKeysCommand(await authzFromSession());
}

export async function loadApiKeyAction(id: string) {
  return loadApiKeyCommand(await authzFromSession(), id);
}

export async function getApiKeyDataSourcesAction(id: string) {
  return getApiKeyDataSourcesCommand(await authzFromSession(), id);
}

const DataSourceIdsSchema = z.array(z.string().uuid());

export async function setApiKeyDataSourcesAction(id: string, dataSourceIds: unknown) {
  const updated = await setApiKeyDataSourcesCommand(
    await authzFromSession(),
    id,
    DataSourceIdsSchema.parse(dataSourceIds),
  );
  revalidatePath(`/api-keys/${id}`);
  return updated;
}

export async function createApiKeyAction(input: unknown) {
  const created = await createApiKeyCommand(
    await authzFromSession(),
    ApiKeyCreateSchema.parse(input),
  );
  revalidatePath("/api-keys");
  return created;
}

export async function duplicateApiKeyAction(apiKeyId: string, name?: string) {
  const created = await duplicateApiKeyCommand(
    await authzFromSession(),
    ApiKeyDuplicateSchema.parse({ apiKeyId, ...(name ? { name } : {}) }),
  );
  revalidatePath("/api-keys");
  return created;
}

export async function updateApiKeyAction(id: string, input: unknown) {
  const updated = await updateApiKeyCommand(
    await authzFromSession(),
    id,
    ApiKeyUpdateSchema.parse(input),
  );
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return updated;
}

export async function setApiKeyScopeAction(id: string, input: unknown) {
  const updated = await withServiceErrorTranslation(async () =>
    setApiKeyScopeCommand(await authzFromSession(), id, ApiKeyScopeSchema.parse(input)),
  );
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return updated;
}

/**
 * End-user (ABAC) mapping only — editable even on service-owned grants, where
 * the scope editor above is rejected by the ownership guard.
 */
export async function setApiKeyAccessMappingAction(id: string, input: unknown) {
  const updated = await setApiKeyAccessMappingCommand(
    await authzFromSession(),
    id,
    ApiKeyAccessMappingSchema.parse(input),
  );
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return updated;
}

export async function addApiKeyCollectionsAction(id: string, input: unknown) {
  const updated = await withServiceErrorTranslation(async () =>
    addApiKeyCollectionsCommand(
      await authzFromSession(),
      id,
      AddApiKeyCollectionsSchema.parse(input),
    ),
  );
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return updated;
}

export async function setApiKeyGroupingAction(id: string, input: unknown) {
  const updated = await setApiKeyGroupingCommand(
    await authzFromSession(),
    id,
    ApiKeyGroupingSchema.parse(input),
  );
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return updated;
}

export async function setApiKeyTagsAction(id: string, input: unknown) {
  const updated = await setApiKeyTagsCommand(
    await authzFromSession(),
    id,
    ApiKeyTagsSchema.parse(input),
  );
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return updated;
}

export async function rotateApiKeyAction(id: string) {
  const rotated = await withServiceErrorTranslation(async () =>
    rotateApiKeyCommand(await authzFromSession(), id),
  );
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return rotated;
}

export async function revokeApiKeyAction(id: string) {
  const revoked = await withServiceErrorTranslation(async () =>
    revokeApiKeyCommand(await authzFromSession(), id),
  );
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return revoked;
}

export async function deleteApiKeyAction(id: string) {
  const res = await withServiceErrorTranslation(async () =>
    deleteApiKeyCommand(await authzFromSession(), id),
  );
  revalidatePath("/api-keys");
  return res;
}
