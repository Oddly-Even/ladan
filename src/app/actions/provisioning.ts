"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import { runBulk, type BulkResult } from "@/lib/commands/bulk";
import {
  ProvisionGrantTargetSchema,
  UnprovisionGrantTargetSchema,
} from "@/lib/schemas/provisioning";
import { loadIntegrationList } from "@/lib/net/integration-fetch";
import {
  discoverServiceDestinations,
  discoverServiceUserSurfaces,
} from "@/lib/integrations/registry";
import {
  getGrantTargetBindingCommand,
  getProvisionBindingDetailCommand,
  getProvisionChangesCommand,
  getProvisionDriftCommand,
  listProvisionableGroupsCommand,
  listProvisionableModelsCommand,
  provisionGrantToTargetCommand,
  syncGrantProvisioningCommand,
  unprovisionGrantFromTargetCommand,
} from "@/lib/commands/provisioning";
import { syncServiceChannelCommand } from "@/lib/commands/services";
import { findServiceForGrant } from "@/lib/services/store";
import { withServiceErrorTranslation } from "@/lib/services/error-i18n";
import type { AuthzContext } from "@/lib/auth/authz-context";

export async function provisionGrantToTargetAction(input: unknown) {
  const parsed = ProvisionGrantTargetSchema.parse(input);
  const result = await withServiceErrorTranslation(async () =>
    provisionGrantToTargetCommand(await authzFromSession(), parsed),
  );
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${parsed.apiKeyId}`);
  return result;
}

export async function unprovisionGrantFromTargetAction(input: unknown) {
  const parsed = UnprovisionGrantTargetSchema.parse(input);
  const result = await withServiceErrorTranslation(async () =>
    unprovisionGrantFromTargetCommand(await authzFromSession(), parsed),
  );
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${parsed.apiKeyId}`);
  return result;
}

/**
 * Route a sync to the right owner: a service-owned grant syncs through its
 * service command (so the channel's operation state and timestamps stay
 * truthful, audited as `admin.service.sync_channel`); a standalone grant syncs
 * through the generic provisioning command.
 */
async function dispatchGrantSync(authz: AuthzContext, apiKeyId: string) {
  const owner = await findServiceForGrant(apiKeyId);
  if (owner) return syncServiceChannelCommand(authz, owner.slug, apiKeyId);
  return syncGrantProvisioningCommand(authz, apiKeyId);
}

export async function getGrantTargetBindingAction(apiKeyId: string) {
  return getGrantTargetBindingCommand(await authzFromSession(), apiKeyId);
}

export async function getProvisionDriftAction(apiKeyId: string) {
  return getProvisionDriftCommand(await authzFromSession(), apiKeyId);
}

export async function getProvisionChangesAction(apiKeyId: string) {
  return getProvisionChangesCommand(await authzFromSession(), apiKeyId);
}

export async function syncGrantProvisioningAction(apiKeyId: string) {
  const result = await withServiceErrorTranslation(async () =>
    dispatchGrantSync(await authzFromSession(), apiKeyId),
  );
  revalidatePath("/api-keys");
  revalidatePath(`/api-keys/${apiKeyId}`);
  return result;
}

/**
 * Re-push a set of provisioned grants to their targets — the "Sync selected"
 * bulk action on the integration pages. Fans the selection out over the
 * per-grant sync command (each keeps its own authz + audit + downstream push)
 * via `runBulk`, so one unreachable target never aborts the rest.
 */
export async function syncGrantsProvisioningAction(apiKeyIds: string[]): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("manage", "ApiKey");
  const result = await runBulk(apiKeyIds, (id) => dispatchGrantSync(authz, id));
  revalidatePath("/api-keys");
  revalidatePath("/integrations/openwebui");
  revalidatePath("/integrations/eneo");
  return result;
}

export async function getProvisionBindingDetailAction(apiKeyId: string) {
  return getProvisionBindingDetailCommand(await authzFromSession(), apiKeyId);
}

// The four picker loaders below return a structured `ProvisionLoad` so an
// unreachable-target failure (ECONNREFUSED, DNS, …) reaches the client as data
// — Next.js redacts thrown server-action messages in production, which would
// otherwise erase the reason. The underlying command still throws the readable
// IntegrationUnreachableError, so the management MCP keeps the named message.
export async function listProvisionableModelsAction(connectionId: string) {
  const authz = await authzFromSession();
  return loadIntegrationList(() => listProvisionableModelsCommand(authz, connectionId));
}

export async function listProvisionableGroupsAction(connectionId: string) {
  const authz = await authzFromSession();
  return loadIntegrationList(() => listProvisionableGroupsCommand(authz, connectionId));
}

export async function listServiceDestinationsAction(
  integrationKey: "eneo" | "openwebui",
  connectionId: string,
) {
  const authz = await authzFromSession();
  return loadIntegrationList(() =>
    discoverServiceDestinations(authz, integrationKey, connectionId),
  );
}

export async function listServiceUserSurfacesAction(
  integrationKey: "eneo" | "openwebui",
  connectionId: string,
  destinationId: string,
) {
  const authz = await authzFromSession();
  return loadIntegrationList(() =>
    discoverServiceUserSurfaces(authz, integrationKey, connectionId, destinationId),
  );
}
