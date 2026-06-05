"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  OpenWebUiConnectionCreateSchema,
  OpenWebUiConnectionUpdateSchema,
  OpenWebUiPairSchema,
} from "@/lib/schemas/openwebui";
import {
  createOpenWebUiConnectionCommand,
  deleteOpenWebUiConnectionCommand,
  listOpenWebUiConnectionsCommand,
  pairOpenWebUiConnectionCommand,
  unpairOpenWebUiConnectionCommand,
  updateOpenWebUiConnectionCommand,
} from "@/lib/commands/openwebui";

const REVALIDATE_PATH = "/integrations/openwebui";

export async function listOpenWebUiConnectionsAction() {
  return listOpenWebUiConnectionsCommand(await authzFromSession());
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

export async function pairOpenWebUiConnectionAction(id: string, exposedServerIds: string[]) {
  const res = await pairOpenWebUiConnectionCommand(
    await authzFromSession(),
    id,
    OpenWebUiPairSchema.parse({ exposedServerIds }),
  );
  revalidatePath(REVALIDATE_PATH);
  return res;
}

export async function unpairOpenWebUiConnectionAction(id: string) {
  const res = await unpairOpenWebUiConnectionCommand(await authzFromSession(), id);
  revalidatePath(REVALIDATE_PATH);
  return res;
}
