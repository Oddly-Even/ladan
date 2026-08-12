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

/**
 * Refresh the surfaces that render grant state. Grants have no page of their
 * own — a service owns its channels' grants, and the access matrix is where
 * standalone ones are inspected — so a grant mutation revalidates those two
 * rather than the retired `/api-keys` routes.
 */
function revalidateGrantSurfaces() {
  revalidatePath("/services");
  revalidatePath("/services/matrix");
}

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
  revalidateGrantSurfaces();
  return updated;
}

export async function createApiKeyAction(input: unknown) {
  const created = await createApiKeyCommand(
    await authzFromSession(),
    ApiKeyCreateSchema.parse(input),
  );
  revalidateGrantSurfaces();
  return created;
}

export async function duplicateApiKeyAction(apiKeyId: string, name?: string) {
  const created = await duplicateApiKeyCommand(
    await authzFromSession(),
    ApiKeyDuplicateSchema.parse({ apiKeyId, ...(name ? { name } : {}) }),
  );
  revalidateGrantSurfaces();
  return created;
}

export async function updateApiKeyAction(id: string, input: unknown) {
  const updated = await updateApiKeyCommand(
    await authzFromSession(),
    id,
    ApiKeyUpdateSchema.parse(input),
  );
  revalidateGrantSurfaces();
  return updated;
}

export async function setApiKeyScopeAction(id: string, input: unknown) {
  const updated = await withServiceErrorTranslation(async () =>
    setApiKeyScopeCommand(await authzFromSession(), id, ApiKeyScopeSchema.parse(input)),
  );
  revalidateGrantSurfaces();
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
  revalidateGrantSurfaces();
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
  revalidateGrantSurfaces();
  return updated;
}

export async function setApiKeyGroupingAction(id: string, input: unknown) {
  const updated = await setApiKeyGroupingCommand(
    await authzFromSession(),
    id,
    ApiKeyGroupingSchema.parse(input),
  );
  revalidateGrantSurfaces();
  return updated;
}

export async function setApiKeyTagsAction(id: string, input: unknown) {
  const updated = await setApiKeyTagsCommand(
    await authzFromSession(),
    id,
    ApiKeyTagsSchema.parse(input),
  );
  revalidateGrantSurfaces();
  return updated;
}

export async function rotateApiKeyAction(id: string) {
  const rotated = await withServiceErrorTranslation(async () =>
    rotateApiKeyCommand(await authzFromSession(), id),
  );
  revalidateGrantSurfaces();
  return rotated;
}

export async function revokeApiKeyAction(id: string) {
  const revoked = await withServiceErrorTranslation(async () =>
    revokeApiKeyCommand(await authzFromSession(), id),
  );
  revalidateGrantSurfaces();
  return revoked;
}

export async function deleteApiKeyAction(id: string) {
  const res = await withServiceErrorTranslation(async () =>
    deleteApiKeyCommand(await authzFromSession(), id),
  );
  revalidateGrantSurfaces();
  return res;
}
