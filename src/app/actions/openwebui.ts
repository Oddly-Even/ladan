"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import { loadIntegrationList } from "@/lib/net/integration-fetch";
import {
  OpenWebUiConnectionCreateSchema,
  OpenWebUiConnectionTestSchema,
  OpenWebUiConnectionUpdateSchema,
  OpenWebUiContentSchema,
  OpenWebUiProvisioningSchema,
} from "@/lib/schemas/openwebui";
import {
  createOpenWebUiConnectionCommand,
  deleteOpenWebUiConnectionCommand,
  listOpenWebUiBaseModelsCommand,
  listOpenWebUiBaseModelsForCredentialsCommand,
  listOpenWebUiConnectionsCommand,
  loadOpenWebUiContentCommand,
  setupOpenWebUiConnectionCommand,
  testOpenWebUiConnectionCommand,
  unpairOpenWebUiConnectionCommand,
  updateOpenWebUiConnectionCommand,
  updateOpenWebUiContentCommand,
  updateOpenWebUiProvisioningCommand,
} from "@/lib/commands/openwebui";
import { withServiceErrorTranslation } from "@/lib/services/error-i18n";

const REVALIDATE_PATH = "/integrations/openwebui";
const CONTENT_PATH = "/integrations/openwebui/content";

export async function listOpenWebUiConnectionsAction() {
  return listOpenWebUiConnectionsCommand(await authzFromSession());
}

export async function listOpenWebUiBaseModelsAction(id: string) {
  const authz = await authzFromSession();
  return loadIntegrationList(() => listOpenWebUiBaseModelsCommand(authz, id));
}

export async function testOpenWebUiConnectionAction(input: unknown) {
  return testOpenWebUiConnectionCommand(
    await authzFromSession(),
    OpenWebUiConnectionTestSchema.parse(input),
  );
}

export async function listOpenWebUiBaseModelsForCredentialsAction(input: unknown) {
  return listOpenWebUiBaseModelsForCredentialsCommand(
    await authzFromSession(),
    OpenWebUiConnectionTestSchema.parse(input),
  );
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
  const res = await withServiceErrorTranslation(async () =>
    deleteOpenWebUiConnectionCommand(await authzFromSession(), id),
  );
  revalidatePath(REVALIDATE_PATH);
  return res;
}

export async function setupOpenWebUiConnectionAction(id: string) {
  const res = await setupOpenWebUiConnectionCommand(await authzFromSession(), id);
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
