"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  ProvisionGrantTargetSchema,
  UnprovisionGrantTargetSchema,
} from "@/lib/schemas/provisioning";
import {
  getGrantTargetBindingCommand,
  getProvisionBindingDetailCommand,
  getProvisionDriftCommand,
  listProvisionableAssistantsCommand,
  listProvisionableGroupsCommand,
  listProvisionableModelsCommand,
  listProvisionableSpacesCommand,
  provisionGrantToTargetCommand,
  syncGrantProvisioningCommand,
  unprovisionGrantFromTargetCommand,
} from "@/lib/commands/provisioning";

export async function provisionGrantToTargetAction(input: unknown) {
  const parsed = ProvisionGrantTargetSchema.parse(input);
  const result = await provisionGrantToTargetCommand(await authzFromSession(), parsed);
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${parsed.apiKeyId}`);
  return result;
}

export async function unprovisionGrantFromTargetAction(input: unknown) {
  const parsed = UnprovisionGrantTargetSchema.parse(input);
  const result = await unprovisionGrantFromTargetCommand(await authzFromSession(), parsed);
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${parsed.apiKeyId}`);
  return result;
}

export async function getGrantTargetBindingAction(apiKeyId: string) {
  return getGrantTargetBindingCommand(await authzFromSession(), apiKeyId);
}

export async function getProvisionDriftAction(apiKeyId: string) {
  return getProvisionDriftCommand(await authzFromSession(), apiKeyId);
}

export async function syncGrantProvisioningAction(apiKeyId: string) {
  const result = await syncGrantProvisioningCommand(await authzFromSession(), apiKeyId);
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${apiKeyId}`);
  return result;
}

export async function getProvisionBindingDetailAction(apiKeyId: string) {
  return getProvisionBindingDetailCommand(await authzFromSession(), apiKeyId);
}

export async function listProvisionableModelsAction(connectionId: string) {
  return listProvisionableModelsCommand(await authzFromSession(), connectionId);
}

export async function listProvisionableGroupsAction(connectionId: string) {
  return listProvisionableGroupsCommand(await authzFromSession(), connectionId);
}

export async function listProvisionableSpacesAction(connectionId: string) {
  return listProvisionableSpacesCommand(await authzFromSession(), connectionId);
}

export async function listProvisionableAssistantsAction(connectionId: string, spaceId: string) {
  return listProvisionableAssistantsCommand(await authzFromSession(), connectionId, spaceId);
}
