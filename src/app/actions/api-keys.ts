"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authzFromSession } from "@/lib/auth/authz";
import {
  AddApiKeyCollectionsSchema,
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
  setApiKeyDataSourcesCommand,
  setApiKeyGroupingCommand,
  setApiKeyScopeCommand,
  setApiKeyTagsCommand,
  updateApiKeyCommand,
} from "@/lib/commands/api-keys";
import { runBulk, type BulkResult } from "@/lib/commands/bulk";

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
  const updated = await setApiKeyScopeCommand(
    await authzFromSession(),
    id,
    ApiKeyScopeSchema.parse(input),
  );
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return updated;
}

export async function addApiKeyCollectionsAction(id: string, input: unknown) {
  const updated = await addApiKeyCollectionsCommand(
    await authzFromSession(),
    id,
    AddApiKeyCollectionsSchema.parse(input),
  );
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return updated;
}

/**
 * Grants the goal funnel can attach a freshly-built space to — active grants that
 * expose over MCP (the funnel's reach surface). Lazy-fetched at the funnel's
 * expose step so a grant created moments earlier shows up.
 */
export async function listAttachableGrantsAction(): Promise<{ id: string; name: string }[]> {
  const grants = await listApiKeysCommand(await authzFromSession());
  return grants
    .filter((g) => g.revokedAt === null && g.surfaces.includes("mcp"))
    .map((g) => ({ id: g.id, name: g.name }));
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
  const rotated = await rotateApiKeyCommand(await authzFromSession(), id);
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return rotated;
}

export async function revokeApiKeyAction(id: string) {
  const revoked = await revokeApiKeyCommand(await authzFromSession(), id);
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${id}`);
  return revoked;
}

export async function deleteApiKeyAction(id: string) {
  const res = await deleteApiKeyCommand(await authzFromSession(), id);
  revalidatePath("/api-keys");
  return res;
}

/* Bulk actions — fan out over the single-item commands via `runBulk`, so each
   grant keeps its own RBAC check + audit row. */

export async function bulkRevokeApiKeysAction(ids: string[]): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("manage", "ApiKey");
  const result = await runBulk(ids, (id) => revokeApiKeyCommand(authz, id));
  revalidatePath("/api-keys");
  return result;
}

export async function bulkDeleteApiKeysAction(ids: string[]): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("manage", "ApiKey");
  const result = await runBulk(ids, (id) => deleteApiKeyCommand(authz, id));
  revalidatePath("/api-keys");
  return result;
}

export async function bulkTagApiKeysAction(ids: string[], tagLabel: string): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("manage", "ApiKey");
  const input = ApiKeyTagsSchema.parse({ tags: [tagLabel] });
  const result = await runBulk(ids, (id) => setApiKeyTagsCommand(authz, id, input));
  revalidatePath("/api-keys");
  return result;
}
