"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import { EneoConnectionCreateSchema, EneoConnectionUpdateSchema } from "@/lib/schemas/eneo";
import {
  createEneoConnectionCommand,
  deleteEneoConnectionCommand,
  listEneoConnectionsCommand,
  updateEneoConnectionCommand,
} from "@/lib/commands/eneo";
import { withServiceErrorTranslation } from "@/lib/services/error-i18n";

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
  const res = await withServiceErrorTranslation(async () =>
    deleteEneoConnectionCommand(await authzFromSession(), id),
  );
  revalidatePath(REVALIDATE_PATH);
  return res;
}
