/**
 * Service ("tjänst") commands — shared controller for the web actions
 * (`src/app/actions/services.ts`) and the management MCP tools.
 *
 * A service is the operator-facing aggregate over the existing control plane:
 * it declares purpose + knowledge (collections) + channels (each channel = one
 * grant). Invariants enforced HERE, not in the store:
 *
 *  - A channel's grant ceiling must exactly match the service's collections.
 *    Unrestricted grants (`[]` ceiling) can never be service channels.
 *  - Channel attach/detach touches credentials, so it is gated on
 *    `manage ApiKey` IN ADDITION to the Service subject — editors manage the
 *    service's own fields and knowledge; channels stay admin-only.
 *  - Deleting/archiving a service only removes link rows; grants, collections,
 *    endpoints, and downstream resources are never touched.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { loadApiKeyWithScope, setApiKeyScope } from "@/lib/auth/api-keys";
import { loadServiceCandidates, type ServiceCandidateProjection } from "@/lib/services/candidates";
import {
  attachServiceChannel,
  attachServiceCollection,
  createService,
  deleteService,
  detachServiceChannel,
  detachServiceCollection,
  findServiceForGrant,
  listServiceCollectionIds,
  listServices,
  loadServiceById,
  loadServiceBySlug,
  updateService,
  type ServiceDetail,
  type ServiceListEntry,
  type ServiceRow,
} from "@/lib/services/store";
import type {
  ServiceAdoptCandidate,
  ServiceAttachChannel,
  ServiceAttachCollection,
  ServiceCreate,
  ServiceCreateFromSetup,
  ServiceUpdate,
} from "@/lib/schemas/service";
import { slugify } from "@/lib/text/slug";
import { IMPLICIT_CAPABILITIES, isExplicitOnlyCapability } from "@/lib/mcp/tools/capabilities";
import { actorFields } from "./audit";

/**
 * The service candidates derivable from the current control plane (grants +
 * bindings + chat endpoints), plus the headless technical-access list. Plain
 * read — nothing is created or provisioned.
 */
export function listServiceCandidatesCommand(
  authz: AuthzContext,
): Promise<ServiceCandidateProjection> {
  authz.require("read", "Service");
  return loadServiceCandidates();
}

export function listServicesCommand(authz: AuthzContext): Promise<ServiceListEntry[]> {
  authz.require("read", "Service");
  return listServices();
}

export async function getServiceCommand(authz: AuthzContext, slug: string): Promise<ServiceDetail> {
  authz.require("read", "Service");
  const detail = await loadServiceBySlug(slug);
  if (!detail) throw new Error(`service "${slug}" not found`);
  return detail;
}

export function createServiceCommand(
  authz: AuthzContext,
  input: ServiceCreate,
): Promise<ServiceRow> {
  authz.require("create", "Service");
  return withAudit(
    {
      action: "admin.service.create",
      ...actorFields(authz),
      targetType: "service",
      resolveTargetId: (s: ServiceRow) => s.id,
      params: input,
    },
    // Owner is NOT inferred from the audit actor (actorRef is an audit label,
    // not a guaranteed user row) — set it explicitly via updateServiceCommand.
    async () => createService(input),
  );
}

export async function updateServiceCommand(
  authz: AuthzContext,
  slug: string,
  patch: ServiceUpdate,
): Promise<ServiceRow> {
  authz.require("update", "Service");
  const existing = await requireService(slug);
  return withAudit(
    {
      action: "admin.service.update",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug, ...patch },
    },
    async () => {
      const row = await updateService(existing.id, patch);
      if (!row) throw new Error(`service "${slug}" not found`);
      if (patch.capabilities) await syncServiceChannelScopes(existing.id);
      return row;
    },
  );
}

export async function archiveServiceCommand(
  authz: AuthzContext,
  slug: string,
): Promise<ServiceRow> {
  return setArchived(authz, slug, true);
}

export async function unarchiveServiceCommand(
  authz: AuthzContext,
  slug: string,
): Promise<ServiceRow> {
  return setArchived(authz, slug, false);
}

async function setArchived(
  authz: AuthzContext,
  slug: string,
  archived: boolean,
): Promise<ServiceRow> {
  authz.require("update", "Service");
  const existing = await requireService(slug);
  if (archived && existing.channels.some((channel) => !channel.grantRevoked)) {
    throw new Error("remove or revoke every active channel before archiving the service");
  }
  return withAudit(
    {
      action: archived ? "admin.service.archive" : "admin.service.unarchive",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug },
    },
    async () => {
      const row = await updateService(existing.id, { archivedAt: archived ? new Date() : null });
      if (!row) throw new Error(`service "${slug}" not found`);
      return row;
    },
  );
}

/**
 * Hard delete. Idempotent (`found: false` when the slug is already gone). Only
 * link rows cascade — the underlying grants/collections are never touched.
 */
export async function deleteServiceCommand(
  authz: AuthzContext,
  slug: string,
): Promise<{ found: boolean; id: string | null }> {
  authz.require("delete", "Service");
  const existing = await loadServiceBySlug(slug);
  if (!existing) return { found: false, id: null };
  if (existing.channels.length > 0) {
    throw new Error("a service with channels cannot be deleted; remove the channels first");
  }
  return withAudit(
    {
      action: "admin.service.delete",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug },
    },
    async () => {
      const found = await deleteService(existing.id);
      return { found, id: existing.id };
    },
  );
}

export async function attachServiceCollectionCommand(
  authz: AuthzContext,
  slug: string,
  input: ServiceAttachCollection,
): Promise<ServiceDetail> {
  authz.require("update", "Service");
  const existing = await requireService(slug);
  return withAudit(
    {
      action: "admin.service.attach_collection",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug, ...input },
    },
    async () => {
      await attachServiceCollection(existing.id, input.collectionId);
      await syncServiceChannelScopes(existing.id);
      return (await loadServiceBySlug(slug))!;
    },
  );
}

/**
 * Detach knowledge from the service and narrow every owned channel to the new
 * declaration. The service is authoritative; operators never have to repeat
 * the same scope edit on each generated grant.
 */
export async function detachServiceCollectionCommand(
  authz: AuthzContext,
  slug: string,
  collectionId: string,
): Promise<ServiceDetail> {
  authz.require("update", "Service");
  const existing = await requireService(slug);
  if (
    existing.collections.length === 1 &&
    existing.channels.some((channel) => !channel.grantRevoked)
  ) {
    throw new Error(
      "cannot remove the service's last knowledge space while it has active channels",
    );
  }

  return withAudit(
    {
      action: "admin.service.detach_collection",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug, collectionId },
    },
    async () => {
      await detachServiceCollection(existing.id, collectionId);
      await syncServiceChannelScopes(existing.id);
      return (await loadServiceBySlug(slug))!;
    },
  );
}

/**
 * Connect a grant to the service as a channel. Gated on `manage ApiKey` in
 * addition to the Service subject (channels are credentials). Enforces the
 * ceiling-subset invariant and the explicit-unrestricted rule.
 */
export async function attachServiceChannelCommand(
  authz: AuthzContext,
  slug: string,
  input: ServiceAttachChannel,
): Promise<ServiceDetail> {
  authz.require("update", "Service");
  authz.require("manage", "ApiKey");
  const existing = await requireService(slug);

  const grant = await loadApiKeyWithScope(input.apiKeyId);
  if (!grant) throw new Error(`api key ${input.apiKeyId} not found`);
  if (grant.revokedAt !== null) throw new Error(`grant "${grant.name}" is revoked`);

  const already = await findServiceForGrant(input.apiKeyId);
  if (already) {
    throw new Error(
      already.serviceId === existing.id
        ? `grant "${grant.name}" is already a channel of this service`
        : `grant "${grant.name}" is already a channel of service "${already.name}" — a grant serves exactly one service`,
    );
  }

  const declaredIds = await listServiceCollectionIds(existing.id);
  if (declaredIds.length === 0) {
    throw new Error("attach knowledge to the service before adding a channel");
  }
  if (grant.collectionIds.length === 0) {
    throw new Error(
      `grant "${grant.name}" is unrestricted — service channels must be locked to exactly the service's knowledge`,
    );
  }
  const declared = new Set(declaredIds);
  const reached = new Set(grant.collectionIds);
  const outside = grant.collectionIds.filter((id) => !declared.has(id));
  const missing = declaredIds.filter((id) => !reached.has(id));
  if (outside.length > 0 || missing.length > 0) {
    throw new Error(
      `grant "${grant.name}" does not match the service policy (${outside.length} outside, ${missing.length} missing)`,
    );
  }
  const grantCapabilities = grant.capabilities;
  if (
    grantCapabilities === null ||
    grantCapabilities.length !== existing.capabilityScope.length ||
    existing.capabilityScope.some((capability) => !grantCapabilities.includes(capability))
  ) {
    throw new Error(`grant "${grant.name}" does not match the service's behavior policy`);
  }

  return withAudit(
    {
      action: "admin.service.attach_channel",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug, ...input },
    },
    async () => {
      await attachServiceChannel(
        existing.id,
        input.apiKeyId,
        input.label ?? grant.name,
        input.mode,
      );
      return (await loadServiceBySlug(slug))!;
    },
  );
}

/** Detach a channel. The grant itself is untouched (never revoked here). */
export async function detachServiceChannelCommand(
  authz: AuthzContext,
  slug: string,
  apiKeyId: string,
): Promise<ServiceDetail> {
  authz.require("update", "Service");
  authz.require("manage", "ApiKey");
  const existing = await requireService(slug);
  const channel = existing.channels.find((entry) => entry.apiKeyId === apiKeyId);
  if (!channel) throw new Error(`no channel for grant ${apiKeyId} on service "${slug}"`);
  const grant = await loadApiKeyWithScope(apiKeyId);
  if (grant && grant.revokedAt === null) {
    throw new Error(
      `channel "${channel.label}" is still active — revoke or unpublish its grant before removing it from the service`,
    );
  }
  return withAudit(
    {
      action: "admin.service.detach_channel",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug, apiKeyId },
    },
    async () => {
      const found = await detachServiceChannel(existing.id, apiKeyId);
      if (!found) throw new Error(`no channel for grant ${apiKeyId} on service "${slug}"`);
      return (await loadServiceBySlug(slug))!;
    },
  );
}

/**
 * Adopt a Stage-1 candidate: create the service, declare the grant's ceiling
 * as its knowledge, and attach the grant as the first channel — composing the
 * commands above so every step carries its own RBAC check and audit row.
 * Nothing downstream is recreated or re-provisioned; the grant keeps its
 * token, binding, and endpoints untouched.
 */
export async function adoptServiceCandidateCommand(
  authz: AuthzContext,
  input: ServiceAdoptCandidate,
): Promise<ServiceDetail> {
  // Fail fast on the channel gates before creating anything.
  authz.require("create", "Service");
  authz.require("manage", "ApiKey");

  const grant = await loadApiKeyWithScope(input.apiKeyId);
  if (!grant) throw new Error(`api key ${input.apiKeyId} not found`);
  if (grant.revokedAt !== null) throw new Error(`grant "${grant.name}" is revoked`);
  if (grant.collectionIds.length === 0) {
    throw new Error(
      `grant "${grant.name}" is unrestricted — restrict it before reconciling it as a service`,
    );
  }
  const already = await findServiceForGrant(input.apiKeyId);
  if (already) {
    throw new Error(`grant "${grant.name}" is already a channel of service "${already.name}"`);
  }
  if (grant.capabilities?.some(isExplicitOnlyCapability)) {
    throw new Error(`grant "${grant.name}" contains administrative capabilities`);
  }

  await createServiceCommand(authz, {
    slug: input.slug,
    name: input.name,
    purpose: input.purpose,
    audience: input.audience,
    capabilities: [...(grant.capabilities ?? IMPLICIT_CAPABILITIES)].filter(
      (capability) => !isExplicitOnlyCapability(capability),
    ) as NonNullable<ServiceCreate["capabilities"]>,
  });
  for (const collectionId of grant.collectionIds) {
    await attachServiceCollectionCommand(authz, input.slug, { collectionId });
  }
  const candidate = (await loadServiceCandidates()).candidates.find(
    (entry) => entry.apiKeyId === input.apiKeyId,
  );
  return attachServiceChannelCommand(authz, input.slug, {
    apiKeyId: input.apiKeyId,
    mode:
      candidate?.channel.type === "integration"
        ? "managed_integration"
        : candidate?.channel.type === "chat"
          ? "completion_chat"
          : "direct_mcp",
  });
}

/**
 * The build wizard's orchestration: declare the service the wizard just
 * assembled — a deduped slug from the name, the purpose from the operator's
 * goal, and the applied spaces as knowledge (first one primary). Channels are
 * attached afterward by the wizard's expose step (or later by the operator);
 * a service with zero channels is a legitimate draft. Composes the create/
 * attach commands, so each step keeps its own RBAC check and audit row.
 */
export async function createServiceFromSetupCommand(
  authz: AuthzContext,
  input: ServiceCreateFromSetup,
): Promise<ServiceDetail> {
  authz.require("create", "Service");
  const slug = await uniqueServiceSlug(slugify(input.name, "tjanst"));
  await createServiceCommand(authz, {
    slug,
    name: input.name,
    purpose: input.purpose,
    audience: input.audience,
  });
  for (const collectionId of input.collectionIds) {
    await attachServiceCollectionCommand(authz, slug, { collectionId });
  }
  return requireService(slug);
}

async function uniqueServiceSlug(base: string): Promise<string> {
  let candidate = base;
  for (let n = 2; await loadServiceBySlug(candidate); n += 1) {
    candidate = `${base}-${n}`;
  }
  return candidate;
}

async function requireService(slug: string): Promise<ServiceDetail> {
  const detail = await loadServiceBySlug(slug);
  if (!detail) throw new Error(`service "${slug}" not found`);
  return detail;
}

/** Full-replace the collection ceiling on every live channel owned by a service. */
async function syncServiceChannelScopes(serviceId: string): Promise<void> {
  const detail = await loadServiceById(serviceId);
  if (!detail) return;
  const collectionIds = detail.collections.map((collection) => collection.collectionId);
  for (const channel of detail.channels) {
    const grant = await loadApiKeyWithScope(channel.apiKeyId);
    if (!grant || grant.revokedAt !== null) continue;
    await setApiKeyScope(channel.apiKeyId, {
      collectionIds,
      capabilities: detail.capabilityScope,
    });
  }
}
