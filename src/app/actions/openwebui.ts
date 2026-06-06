"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  OpenWebUiConnectionCreateSchema,
  OpenWebUiConnectionUpdateSchema,
  OpenWebUiContentSchema,
  OpenWebUiPairSchema,
  OpenWebUiProvisioningSchema,
} from "@/lib/schemas/openwebui";
import {
  createOpenWebUiConnectionCommand,
  deleteOpenWebUiConnectionCommand,
  listOpenWebUiBaseModelsCommand,
  listOpenWebUiConnectionsCommand,
  loadOpenWebUiContentCommand,
  pairOpenWebUiConnectionCommand,
  unpairOpenWebUiConnectionCommand,
  updateOpenWebUiConnectionCommand,
  updateOpenWebUiContentCommand,
  updateOpenWebUiProvisioningCommand,
} from "@/lib/commands/openwebui";

const REVALIDATE_PATH = "/integrations/openwebui";
const CONTENT_PATH = "/integrations/openwebui/content";

export async function listOpenWebUiConnectionsAction() {
  return listOpenWebUiConnectionsCommand(await authzFromSession());
}

export async function listOpenWebUiBaseModelsAction(id: string) {
  return listOpenWebUiBaseModelsCommand(await authzFromSession(), id);
}

export async function createOpenWebUiConnectionAction(input: unknown) {
  const created = await createOpenWebUiConnectionCommand(
    await authzFromSession(),
    OpenWebUiConnectionCreateSchema.parse(input),
  );
  revalidatePath(REVALIDATE_PATH);
  return created;
}

export async function updateOpenWebUiConnectionAction(id: string, input: unknown) {
  const updated = await updateOpenWebUiConnectionCommand(
    await authzFromSession(),
    id,
    OpenWebUiConnectionUpdateSchema.parse(input),
  );
  revalidatePath(REVALIDATE_PATH);
  return updated;
}

export async function deleteOpenWebUiConnectionAction(id: string) {
  const res = await deleteOpenWebUiConnectionCommand(await authzFromSession(), id);
  revalidatePath(REVALIDATE_PATH);
  return res;
}

export async function pairOpenWebUiConnectionAction(id: string, input: unknown) {
  const res = await pairOpenWebUiConnectionCommand(
    await authzFromSession(),
    id,
    OpenWebUiPairSchema.parse(input),
  );
  revalidatePath(REVALIDATE_PATH);
  return res;
}

export async function updateOpenWebUiProvisioningAction(id: string, input: unknown) {
  const res = await updateOpenWebUiProvisioningCommand(
    await authzFromSession(),
    id,
    OpenWebUiProvisioningSchema.parse(input),
  );
  revalidatePath(REVALIDATE_PATH);
  return res;
}

export async function unpairOpenWebUiConnectionAction(id: string) {
  const res = await unpairOpenWebUiConnectionCommand(await authzFromSession(), id);
  revalidatePath(REVALIDATE_PATH);
  return res;
}

export async function loadOpenWebUiContentAction() {
  return loadOpenWebUiContentCommand(await authzFromSession());
}

export async function updateOpenWebUiContentAction(input: unknown) {
  const res = await updateOpenWebUiContentCommand(
    await authzFromSession(),
    OpenWebUiContentSchema.parse(input),
  );
  revalidatePath(REVALIDATE_PATH);
  revalidatePath(CONTENT_PATH);
  return res;
}
