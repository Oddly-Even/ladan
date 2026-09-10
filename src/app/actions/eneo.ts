"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  EneoConnectionCreateSchema,
  EneoConnectionUpdateSchema,
  EneoPersonalChatStatusSchema,
} from "@/lib/schemas/eneo";
import {
  createEneoConnectionCommand,
  deleteEneoConnectionCommand,
  listEneoConnectionsCommand,
  probeEneoConnectionCommand,
  getEneoPersonalChatStatusCommand,
  updateEneoConnectionCommand,
} from "@/lib/commands/eneo";
import { withIntegrationErrorTranslation } from "@/lib/integrations/error-i18n";
import { withServiceErrorTranslation } from "@/lib/services/error-i18n";

const REVALIDATE_PATH = "/integrations/eneo";

export async function listEneoConnectionsAction() {
  return listEneoConnectionsCommand(await authzFromSession());
}

export async function probeEneoConnectionAction(id: string) {
  return probeEneoConnectionCommand(await authzFromSession(), id);
}

/** The personal-chat readiness of a stored connection (switch, support, allowlist). */
export async function getEneoPersonalChatStatusAction(raw: unknown) {
  return getEneoPersonalChatStatusCommand(
    await authzFromSession(),
    EneoPersonalChatStatusSchema.parse(raw),
  );
}

// Create/update validate the credential against the live instance before
// storing it, so both can fail with a classified connection fault — translate it
// rather than letting the raw vendor message (or Next's production digest)
// reach the dialog.
export async function createEneoConnectionAction(input: unknown) {
  const created = await withIntegrationErrorTranslation(async () =>
    createEneoConnectionCommand(await authzFromSession(), EneoConnectionCreateSchema.parse(input)),
  );
  revalidatePath(REVALIDATE_PATH);
  return created;
}

export async function updateEneoConnectionAction(id: string, input: unknown) {
  const updated = await withIntegrationErrorTranslation(async () =>
    updateEneoConnectionCommand(
      await authzFromSession(),
      id,
      EneoConnectionUpdateSchema.parse(input),
    ),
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
