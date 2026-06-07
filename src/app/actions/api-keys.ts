"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  ApiKeyCreateSchema,
  ApiKeyGroupingSchema,
  ApiKeyGroupQuerySchema,
  ApiKeyScopeSchema,
  ApiKeyTagsSchema,
  ApiKeyUpdateSchema,
  createApiKeyCommand,
  deleteApiKeyCommand,
  listApiKeysCommand,
  listApiKeysInGroupCommand,
  loadApiKeyCommand,
  revokeApiKeyCommand,
  rotateApiKeyCommand,
  setApiKeyGroupingCommand,
  setApiKeyScopeCommand,
  setApiKeyTagsCommand,
  updateApiKeyCommand,
} from "@/lib/commands/api-keys";
import { toApiKeyListRow } from "@/app/[locale]/(app)/api-keys/_components/api-key-row";

export async function listApiKeysAction() {
  return listApiKeysCommand(await authzFromSession());
}

export async function loadApiKeyAction(id: string) {
  return loadApiKeyCommand(await authzFromSession(), id);
}

export async function createApiKeyAction(input: unknown) {
  const created = await createApiKeyCommand(
    await authzFromSession(),
    ApiKeyCreateSchema.parse(input),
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

/** Lazy-load one group's grants (as serializable card rows) on expand. */
export async function listApiKeysInGroupAction(input: unknown) {
  const { rows, total } = await listApiKeysInGroupCommand(
    await authzFromSession(),
    ApiKeyGroupQuerySchema.parse(input),
  );
  return { rows: rows.map(toApiKeyListRow), total };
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
