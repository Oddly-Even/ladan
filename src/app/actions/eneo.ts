"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  EneoConnectionCreateSchema,
  EneoConnectionUpdateSchema,
  EneoPairSchema,
  EneoProvisioningKeyMintSchema,
} from "@/lib/schemas/eneo";
import {
  createEneoConnectionCommand,
  deleteEneoConnectionCommand,
  exposeCollectionToEneoCommand,
  listEneoConnectionsCommand,
  listEneoProvisioningKeysCommand,
  mintEneoProvisioningKeyCommand,
  pairEneoConnectionCommand,
  revokeEneoProvisioningKeyCommand,
  unpairEneoConnectionCommand,
  updateEneoConnectionCommand,
} from "@/lib/commands/eneo";
import { ExposeCollectionToIntegrationSchema } from "@/lib/schemas/integrations";

const REVALIDATE_PATH = "/integrations/eneo";

export async function listEneoConnectionsAction() {
  return listEneoConnectionsCommand(await authzFromSession());
}

export async function createEneoConnectionAction(input: unknown) {
  const created = await createEneoConnectionCommand(
    await authzFromSession(),
    EneoConnectionCreateSchema.parse(input),
  );
  revalidatePath(REVALIDATE_PATH);
  return created;
}

export async function updateEneoConnectionAction(id: string, input: unknown) {
  const updated = await updateEneoConnectionCommand(
    await authzFromSession(),
    id,
    EneoConnectionUpdateSchema.parse(input),
  );
  revalidatePath(REVALIDATE_PATH);
  return updated;
}

export async function deleteEneoConnectionAction(id: string) {
  const res = await deleteEneoConnectionCommand(await authzFromSession(), id);
  revalidatePath(REVALIDATE_PATH);
  return res;
}

export async function pairEneoConnectionAction(id: string, input: unknown) {
  const res = await pairEneoConnectionCommand(
    await authzFromSession(),
    id,
    EneoPairSchema.parse(input),
  );
  revalidatePath(REVALIDATE_PATH);
  return res;
}

/**
 * Goal-funnel "Reach": expose one collection to a configured Eneo connection in
 * one click. Revalidates both the integration page and the collection page.
 */
export async function exposeCollectionToEneoAction(input: unknown) {
  const parsed = ExposeCollectionToIntegrationSchema.parse(input);
  const res = await exposeCollectionToEneoCommand(await authzFromSession(), parsed);
  revalidatePath(REVALIDATE_PATH);
  revalidatePath(`/collections/${parsed.collectionSlug}`);
  return res;
}

export async function unpairEneoConnectionAction(id: string) {
  const res = await unpairEneoConnectionCommand(await authzFromSession(), id);
  revalidatePath(REVALIDATE_PATH);
  return res;
}

export async function listEneoProvisioningKeysAction() {
  return listEneoProvisioningKeysCommand(await authzFromSession());
}

/** Mints a provisioning key and returns its cleartext — shown to the operator once. */
export async function mintEneoProvisioningKeyAction(input: unknown) {
  const key = await mintEneoProvisioningKeyCommand(
    await authzFromSession(),
    EneoProvisioningKeyMintSchema.parse(input),
  );
  revalidatePath(REVALIDATE_PATH);
  return key;
}

export async function revokeEneoProvisioningKeyAction(id: string) {
  const res = await revokeEneoProvisioningKeyCommand(await authzFromSession(), id);
  revalidatePath(REVALIDATE_PATH);
  return res;
}
