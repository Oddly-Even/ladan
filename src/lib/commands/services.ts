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
import { and, eq, inArray } from "drizzle-orm";

import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { db } from "@/lib/db/client";
import { dataSource, service } from "@/lib/db/schema";
import { seedDcatChangelogForCollections } from "@/lib/dcat/changelog";
import type { DcatEndpointConfig } from "@/lib/dcat/endpoint-config";
import { replaceResourceTags } from "@/lib/resource-tags";
import {
  loadApiKeyWithScope,
  narrowCollectionCeilingForSubject,
  resolveApiKey,
  resolveApiKeyGrant,
  revokeApiKey,
  rotateApiKey,
  setApiKeyDataSources,
  setApiKeyScope,
} from "@/lib/auth/api-keys";
import { findBindingForGrant } from "@/lib/grants/target-bindings";
import type { CallerIdentity } from "@/lib/auth/oauth/types";
import { loadCollectionBySlug } from "@/lib/providers/collections";
import { compareTier, type AuthorityTier } from "@/lib/authority/tiers";
import type { RuntimeToolModels } from "@/lib/runtime/policy";
import {
  INHERITED_POLICY,
  clearServiceRuntimePolicy,
  countPolicyOverrides,
  loadServiceRuntimePolicy,
  resolveServiceRuntimePolicy,
  saveServiceRuntimePolicy,
  validateServiceRuntimePolicy,
  type ServiceRuntimePolicy,
} from "@/lib/services/runtime-policy";
import type { SensitivityLevel } from "@/lib/confidentiality/levels";
import {
  loadServiceCandidates,
  type ServiceCandidate,
  type ServiceCandidateProjection,
} from "@/lib/services/candidates";
import { classifyForMigration, type MigrationBlockReason } from "@/lib/services/migration";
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
  updateServiceChannel,
  saveServiceSetupState,
  setServiceContentDefault,
  type ServiceDetail,
  type ServiceListEntry,
  type ServiceRow,
} from "@/lib/services/store";
import type {
  ServiceAdoptCandidate,
  ServiceAttachChannel,
  ServiceAttachCollection,
  ServiceCreate,
  ServiceCreateDraft,
  ServiceCreateFromSetup,
  ServiceProvisionKnowledge,
  ServiceChannelDiagnose,
  ServiceChannelRestIntake,
  ServiceDirectCreate,
  ServicePublishChannel,
  ServiceSaveSetupState,
  ServiceSetContentDefault,
  ServiceRuntimePolicyInput,
  ServiceUpdate,
} from "@/lib/schemas/service";
import { ProvisionTargetSchema, type ProvisionGrantTarget } from "@/lib/schemas/provisioning";
import { slugify } from "@/lib/text/slug";
import {
  IMPLICIT_CAPABILITIES,
  isExplicitOnlyCapability,
  PUBLIC_CHANNEL_FORBIDDEN_CAPABILITIES,
  type Capability,
} from "@/lib/mcp/tools/capabilities";
import { collectionMaxSensitivity } from "@/lib/confidentiality/sql";
import { actorFields } from "./audit";
import { assertWithinCallerCeiling, createApiKeyCommand, type ApiKeyCreateInput } from "./api-keys";
import { createCollectionCommand } from "./collections";
// The service is the aggregate root over its channels' grants: it mutates
// them through the NON-PUBLIC cores (the generic commands would reject a
// service-owned grant), and audits every step as `admin.service.*`.
import {
  provisionGrantToTargetCore,
  syncGrantProvisioningCore,
  unprovisionGrantFromTargetCore,
} from "./provisioning";
import { uploadFileCommand } from "./uploaded-files";
import { loadServiceDocumentStats } from "@/lib/services/document-stats";
import { ServiceCommandError } from "@/lib/services/errors";
import { requiresCollections } from "@/lib/services/input-paths";
import { resolveServicePreset } from "@/lib/services/presets";
import { missingServiceRuntimePrerequisites } from "@/lib/services/runtime-prereqs";
import { runtimeEndpointFor } from "@/lib/runtime/urls";
import { findBindingsForGrants } from "@/lib/grants/target-bindings";
import { listEnablements, upsertEnablement } from "@/lib/services/channel-enablements";
import {
  adoptDiscoveredReach,
  resolveChannelUpstream,
  resolveChannelUpstreams,
  type ChannelUpstream,
} from "@/lib/services/channel-upstream";
import type { ServiceChannelCredentialMode } from "@/lib/schemas/service";
import {
  resolveServiceAccessBoundaryGuidance,
  serviceEndpointAuthModes,
  serviceUserSurfaceRequirement,
} from "@/lib/integrations/registry";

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
  if (!detail) throw serviceNotFound(slug);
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
      // Empty slice normalizes to NULL — "no avgränsning"; an empty reach is
      // expressed on the collection axis, mirroring the grant write path.
      const normalized = {
        ...patch,
        ...(patch.knowledgeTags !== undefined
          ? { knowledgeTags: patch.knowledgeTags?.length ? patch.knowledgeTags : null }
          : {}),
      };
      // Caller-ceiling attenuation: a capability change re-stamps every live
      // channel grant via the sync — an api-key caller may only declare
      // capabilities within its own ceiling (operators are unrestricted).
      if (patch.capabilities) {
        await assertWithinCallerCeiling(authz, {
          capabilities: patch.capabilities as Capability[],
          surfaces: ["mcp"],
        });
      }
      const row = await updateService(existing.id, normalized);
      if (!row) throw serviceNotFound(slug);
      // Both the capability set and the tag slice are channel-borne policy —
      // re-stamp every live channel grant when either changes.
      if (patch.capabilities || patch.knowledgeTags !== undefined) {
        await syncServiceChannels(authz, existing.id);
      }
      return row;
    },
  );
}

/**
 * Replace a service's content tags. Tags are the registry's grouping dimension
 * (förvaltning, verksamhetsområde) — the one field that makes ~40 services
 * sliceable. Same replace-semantics and `resource_tag` store as collections, so
 * the shared editor and facet helpers work unchanged.
 */
export async function setServiceContentTagsCommand(
  authz: AuthzContext,
  slug: string,
  tags: { key: string; label: string }[],
): Promise<{ tagged: number }> {
  authz.require("update", "Service");
  const existing = await requireService(slug);
  return withAudit(
    {
      action: "admin.service.update",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { subtype: "set-tags", slug, scope: "content", tags },
    },
    async () => {
      await replaceResourceTags(
        "service",
        existing.id,
        tags.map((tag) => ({ key: tag.key, label: tag.label })),
        db,
        "content",
      );
      return { tagged: tags.length };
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
    throw new ServiceCommandError(
      "ACTIVE_CHANNELS_BLOCK_ARCHIVE",
      {},
      "remove or revoke every active channel before archiving the service",
    );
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
      if (!row) throw serviceNotFound(slug);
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
    throw new ServiceCommandError(
      "CHANNELS_BLOCK_DELETE",
      {},
      "a service with channels cannot be deleted; remove the channels first",
    );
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
      // Caller-ceiling attenuation: attaching a collection WIDENS every live
      // channel grant via the sync — an api-key caller may only widen within
      // its own ceiling (operators are unrestricted).
      await assertWithinCallerCeiling(authz, {
        collections: [input.collectionId],
        surfaces: ["mcp"],
      });
      await attachServiceCollection(existing.id, input.collectionId);
      await syncServiceChannels(authz, existing.id);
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
    requiresCollections(existing.capabilityScope) &&
    existing.channels.some((channel) => !channel.grantRevoked)
  ) {
    // Only a service whose capabilities READ a durable corpus is broken by
    // losing its last space. A workbench-only service never had one.
    throw new ServiceCommandError(
      "LAST_KNOWLEDGE_ACTIVE_CHANNEL",
      {},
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
      await syncServiceChannels(authz, existing.id);
      return (await loadServiceBySlug(slug))!;
    },
  );
}

/**
 * Choose where future uploads and sources are preselected. This changes only
 * authoring convenience — retrieval scope and every channel stay untouched.
 */
export async function setServiceContentDefaultCommand(
  authz: AuthzContext,
  slug: string,
  input: ServiceSetContentDefault,
): Promise<ServiceDetail> {
  authz.require("update", "Service");
  const existing = await requireService(slug);
  return withAudit(
    {
      action: "admin.service.set_content_default",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug, ...input },
    },
    async () => {
      const attached = await setServiceContentDefault(existing.id, input.collectionId);
      if (!attached) {
        throw new ServiceCommandError(
          "COLLECTION_NOT_ATTACHED",
          { collection: input.collectionId, service: existing.name },
          `collection ${input.collectionId} is not part of service "${slug}"`,
        );
      }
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
  if (!grant) throw grantNotFound(input.apiKeyId);
  if (grant.revokedAt !== null) throw grantRevoked(grant.name);

  const binding = await findBindingForGrant(input.apiKeyId);
  assertChannelModeCompatible(input.mode, grant, { binding });

  const already = await findServiceForGrant(input.apiKeyId);
  if (already) {
    throw new ServiceCommandError(
      "GRANT_ALREADY_ATTACHED",
      { grant: grant.name, service: already.name },
      already.serviceId === existing.id
        ? `grant "${grant.name}" is already a channel of this service`
        : `grant "${grant.name}" is already a channel of service "${already.name}" — a grant serves exactly one service`,
    );
  }

  const declaredIds = await listServiceCollectionIds(existing.id);
  if (declaredIds.length === 0 && requiresCollections(existing.capabilityScope)) {
    throw new ServiceCommandError(
      "NO_INPUT_PATH",
      {},
      "this service's behavior reads a knowledge base, so attach one before adding a channel — or switch to a behavior that works on what the caller brings",
    );
  }
  if (grant.collectionIds === null) {
    throw new ServiceCommandError(
      "GRANT_UNRESTRICTED",
      { grant: grant.name },
      `grant "${grant.name}" is unrestricted — service channels must be locked to exactly the service's knowledge`,
    );
  }
  const grantCollectionIds = grant.collectionIds;
  const declared = new Set(declaredIds);
  const reached = new Set(grantCollectionIds);
  const outside = grantCollectionIds.filter((id) => !declared.has(id));
  const missing = declaredIds.filter((id) => !reached.has(id));
  if (outside.length > 0 || missing.length > 0) {
    throw new ServiceCommandError(
      "CHANNEL_SCOPE_MISMATCH",
      { grant: grant.name, outside: outside.length, missing: missing.length },
      `grant "${grant.name}" does not match the service policy (${outside.length} outside, ${missing.length} missing)`,
    );
  }
  const grantCapabilities = grant.capabilities;
  if (
    grantCapabilities === null ||
    grantCapabilities.length !== existing.capabilityScope.length ||
    existing.capabilityScope.some((capability) => !grantCapabilities.includes(capability))
  ) {
    throw new ServiceCommandError(
      "CHANNEL_CAPABILITY_MISMATCH",
      { grant: grant.name },
      `grant "${grant.name}" does not match the service's behavior policy`,
    );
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
      // The avgränsning is service policy like the collection set — align the
      // grant on attach (the next sync would rewrite it anyway; aligning now
      // closes the drift window between attach and the first service save).
      const declaredSlice = [...(existing.knowledgeTags ?? [])].sort().join(",");
      const grantSlice = [...(grant.knowledgeTags ?? [])].sort().join(",");
      if (declaredSlice !== grantSlice) {
        await setApiKeyScope(input.apiKeyId, { knowledgeTags: existing.knowledgeTags ?? null });
      }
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
  if (!channel) throw channelNotFound(apiKeyId, existing.name);
  const grant = await loadApiKeyWithScope(apiKeyId);
  if (grant && grant.revokedAt === null) {
    throw new ServiceCommandError(
      "CHANNEL_ACTIVE",
      { channel: channel.label },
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
      if (!found) throw channelNotFound(apiKeyId, existing.name);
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
  if (!grant) throw grantNotFound(input.apiKeyId);
  if (grant.revokedAt !== null) throw grantRevoked(grant.name);
  if (grant.collectionIds === null) {
    throw new ServiceCommandError(
      "GRANT_UNRESTRICTED",
      { grant: grant.name },
      `grant "${grant.name}" is unrestricted — restrict it before reconciling it as a service`,
    );
  }
  const grantCollectionIds = grant.collectionIds;
  const already = await findServiceForGrant(input.apiKeyId);
  if (already) {
    throw new ServiceCommandError(
      "GRANT_ALREADY_ATTACHED",
      { grant: grant.name, service: already.name },
      `grant "${grant.name}" is already a channel of service "${already.name}"`,
    );
  }
  if (grant.capabilities?.some(isExplicitOnlyCapability)) {
    throw new ServiceCommandError(
      "GRANT_ADMIN_CAPABILITIES",
      { grant: grant.name },
      `grant "${grant.name}" contains administrative capabilities`,
    );
  }

  await createServiceCommand(authz, {
    slug: input.slug,
    name: input.name,
    purpose: input.purpose,
    audience: input.audience,
    capabilities: [...(grant.capabilities ?? IMPLICIT_CAPABILITIES)].filter(
      (capability) => !isExplicitOnlyCapability(capability),
    ) as NonNullable<ServiceCreate["capabilities"]>,
    // Adoption declares the service FROM the grant — inherit its avgränsning,
    // or the first channel sync would silently wipe the grant's slice.
    knowledgeTags: grant.knowledgeTags,
  });
  for (const collectionId of grantCollectionIds) {
    await attachServiceCollectionCommand(authz, input.slug, { collectionId });
  }
  const candidate = (await loadServiceCandidates()).candidates.find(
    (entry) => entry.apiKeyId === input.apiKeyId,
  );
  return attachServiceChannelCommand(authz, input.slug, {
    apiKeyId: input.apiKeyId,
    mode: candidate?.channels[0]?.type === "integration" ? "managed_integration" : "direct_mcp",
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

// ---------------------------------------------------------------------------
// Service-owned orchestration — the builder's and the service page's verbs.
// The service is the aggregate root: these commands mint, scope, provision,
// and tear down the underlying primitives so the operator never assembles
// grants/bindings by hand. Normal service workflows NEVER widen or reuse an
// existing grant — every published channel gets a dedicated one.
// ---------------------------------------------------------------------------

/**
 * The builder's first step: persist the declaration as a draft the moment
 * Purpose is valid. Slug derived + deduped server-side; the builder resumes
 * from the persisted service afterwards (no separate setup-session state).
 *
 * NO kunskapsyta is provisioned here. A knowledge space is one input path among
 * several, and creating one up front pre-decided the question the Inputs step
 * exists to ask — leaving an empty, unused space behind on every service that
 * turned out to analyse attached files instead. The Inputs step creates one
 * when, and only when, the operator picks durable knowledge.
 *
 * A `preset` answers Inputs and Behavior up front, for services that have
 * nothing to configure (see `@/lib/services/presets`). The draft then opens on
 * Destination, the one genuine choice left. An explicit `capabilities` wins over
 * the preset's — a caller that spells them out has already decided.
 */
export async function createServiceDraftCommand(
  authz: AuthzContext,
  input: ServiceCreateDraft,
): Promise<ServiceDetail> {
  authz.require("create", "Service");
  const preset = input.preset ? resolveServicePreset(input.preset) : null;
  const { preset: _preset, ...declaration } = input;
  const slug = await uniqueServiceSlug(slugify(input.name, "tjanst"));
  await createServiceCommand(authz, {
    slug,
    ...declaration,
    ...(preset && !input.capabilities
      ? { capabilities: preset.capabilities as NonNullable<ServiceCreate["capabilities"]> }
      : {}),
  });
  await saveServiceSetupStateCommand(
    authz,
    slug,
    preset ? { step: "destination", inputChoices: preset.inputChoices } : { step: "inputs" },
  );
  return requireService(slug);
}

export async function saveServiceSetupStateCommand(
  authz: AuthzContext,
  slug: string,
  input: ServiceSaveSetupState,
): Promise<ServiceDetail> {
  authz.require("update", "Service");
  const existing = await requireService(slug);
  return withAudit(
    {
      action: "admin.service.save_setup",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug, ...input },
    },
    async () => {
      const setupState = input.publicationDraft?.accessAcknowledgedAt
        ? {
            ...input,
            publicationDraft: {
              ...input.publicationDraft,
              accessAcknowledgedAt: new Date().toISOString(),
              accessAcknowledgedBy: authz.actorRef ?? "operator",
            },
          }
        : input;
      const row = await saveServiceSetupState(existing.id, setupState);
      if (!row) throw serviceNotFound(slug);
      return requireService(slug);
    },
  );
}

/**
 * Give the service its knowledge: create-and-attach a dedicated, isolated
 * space (the default) or attach an existing one (`collectionId`, the Advanced
 * choice). The first dedicated space inherits the service's name; additional
 * spaces may be named by the operator. Its slug is deduped against existing
 * collections.
 */
export async function provisionServiceKnowledgeCommand(
  authz: AuthzContext,
  slug: string,
  input: ServiceProvisionKnowledge,
): Promise<ServiceDetail> {
  authz.require("update", "Service");
  const existing = await requireService(slug);
  if (input.collectionId) {
    return attachServiceCollectionCommand(authz, slug, { collectionId: input.collectionId });
  }
  authz.require("create", "Collection");
  const collectionName = input.name ?? existing.name;
  const collectionSlug = await uniqueCollectionSlug(slugify(collectionName, existing.slug));
  const created = await createCollectionCommand(authz, {
    slug: collectionSlug,
    name: collectionName,
  });
  return attachServiceCollectionCommand(authz, slug, { collectionId: created.id });
}

/**
 * Upload a classified document into one of the service's knowledge spaces.
 * Delegates to the file-upload command (its RBAC + audit + pipeline) after
 * checking the collection actually belongs to this service.
 */
export async function uploadServiceDocumentCommand(
  authz: AuthzContext,
  slug: string,
  collectionId: string,
  file: File,
  classification: { authorityTier?: AuthorityTier; sensitivity?: SensitivityLevel } = {},
) {
  authz.require("update", "Service");
  const existing = await requireService(slug);
  const collection = existing.collections.find((c) => c.collectionId === collectionId);
  if (!collection) {
    throw new ServiceCommandError(
      "COLLECTION_NOT_ATTACHED",
      { collection: collectionId, service: existing.name },
      `collection ${collectionId} is not part of service "${slug}"`,
    );
  }
  return uploadFileCommand(
    authz,
    collection.slug,
    file,
    classification.authorityTier,
    classification.sensitivity,
  );
}

/**
 * One-time reveal returned by an inbound publish. For `direct_mcp` the
 * cleartext bearer is shown once; for `public_mcp` it is null — the channel is
 * anonymous and the enforcement grant's bearer is never handed out.
 */
export type ServicePublishCredential = {
  apiKeyId: string;
  cleartext: string | null;
  endpoints: { slug: string; name: string; mcpUrl: string }[];
};

export type ServicePublishResult = {
  detail: ServiceDetail;
  /** Set for the inbound publishes (`direct_mcp`, `public_mcp`). */
  credential: ServicePublishCredential | null;
};

/**
 * Publish the service to its chosen destination. Order matters:
 *
 *  1. Mint a DEDICATED grant scoped to exactly the service's collections and
 *     capabilities (least privilege; never widens or reuses an existing grant).
 *  2. Attach the channel with the publication intent + the operator's access
 *     acknowledgment persisted — BEFORE any external call, so a crash or
 *     failure leaves a visible, retryable channel instead of nothing.
 *  3. `integration` destinations then provision downstream — failure is
 *     recorded on the channel (`lastOperationError`) and audited, never
 *     swallowed. `direct_mcp` destinations are inbound-only: no external call,
 *     and the grant's one-time cleartext + MCP endpoints come back as
 *     `credential` for the show-once reveal.
 *
 * Returns the refreshed detail either way; the caller reads the channel's
 * publish state rather than catching exceptions.
 */
export async function publishServiceChannelCommand(
  authz: AuthzContext,
  slug: string,
  input: ServicePublishChannel,
): Promise<ServicePublishResult> {
  authz.require("update", "Service");
  authz.require("manage", "ApiKey");
  const existing = await requireService(slug);
  const declaredIds = existing.collections.map((c) => c.collectionId);
  // Input path: a service whose behavior reads a durable corpus needs one. A
  // service that works on what the caller brings (an ephemeral file analysis)
  // publishes with zero knowledge spaces, and its grant gets an explicit EMPTY
  // ceiling rather than an unrestricted one.
  if (declaredIds.length === 0 && requiresCollections(existing.capabilityScope)) {
    throw new ServiceCommandError("NO_INPUT_PATH");
  }
  // Document checks apply only to declared durable knowledge.
  if (declaredIds.length > 0) {
    const documents = await loadServiceDocumentStats(declaredIds);
    if (documents.ready + documents.pending + documents.failed === 0) {
      throw new ServiceCommandError("NO_DOCUMENTS");
    }
    if (documents.ready + documents.pending === 0) {
      throw new ServiceCommandError("NO_USABLE_DOCUMENTS");
    }
  }
  // Runtime prerequisites, asked of the SERVICE's resolved policy rather than
  // the deployment defaults: a capability whose model does not resolve — never
  // registered, or disabled by this service's own policy — would materialize no
  // tools at all, so the channel would publish a surface missing what it
  // declares.
  const missingPrereqs = await missingServiceRuntimePrerequisites(
    existing.id,
    existing.capabilityScope,
  );
  if (missingPrereqs.length > 0) {
    throw new ServiceCommandError(
      "RUNTIME_PREREQ_MISSING",
      { models: missingPrereqs.join(", ") },
      `this service's behavior needs a ${missingPrereqs.join(" and ")} model, but its runtime policy resolves none (not registered on the deployment, or disabled for this service) — those tools would never materialize`,
    );
  }
  if (input.acknowledgeAccess !== true) {
    throw new ServiceCommandError("ACCESS_ACK_REQUIRED");
  }
  const destination = input.destination;

  // No endpoint-reachability pre-flight any more: the channel's runtime URL
  // exists the moment its row does, so there is nothing to be unreachable. What
  // the destination DOES decide is how callers authenticate there. Only a
  // destination whose adapter brokers per-user tokens can take an SSO channel;
  // a `public_mcp` destination serves anonymously.
  const credentialMode: ServiceChannelCredentialMode =
    destination.kind === "public_mcp"
      ? "none"
      : destination.kind === "integration" &&
          destination.target.type === "eneo" &&
          destination.target.perUserSso === true &&
          serviceEndpointAuthModes(destination.target).includes("enterprise_oauth")
        ? "enterprise_oauth"
        : "api_key";

  if (destination.kind === "public_mcp") {
    // An anonymous surface must not carry session intake: uploads onto a
    // public channel are an open write path (storage, transcription spend).
    const intake = (existing.capabilityScope ?? []).filter((capability) =>
      PUBLIC_CHANNEL_FORBIDDEN_CAPABILITIES.has(capability),
    );
    if (intake.length > 0) {
      throw new ServiceCommandError(
        "PUBLIC_CHANNEL_CAPABILITY",
        { capabilities: intake.join(", ") },
        `a public channel cannot carry session-intake capabilities (${intake.join(", ")}) — anyone on the internet could upload`,
      );
    }
    // Bell-LaPadula at the front door: everything the channel can serve must
    // be classified public. The high-water mark per attached space decides.
    for (const attached of existing.collections) {
      const level = await collectionMaxSensitivity(attached.collectionId);
      if (level !== "public") {
        throw new ServiceCommandError(
          "PUBLIC_CHANNEL_SENSITIVITY",
          { collection: attached.name, level },
          `knowledge space "${attached.name}" carries ${level} content — a public channel serves only public-classified content`,
        );
      }
    }
  }

  if (destination.kind === "integration") {
    // The vendor adapter declares whether a separate end-user surface must be
    // picked on top of the destination (Eneo assistant); the arm's shape says
    // whether one was.
    const requirement = serviceUserSurfaceRequirement(destination.target);
    const hasUserSurface =
      destination.target.type === "eneo" && destination.target.assistant !== undefined;
    if (
      requirement === "required-unless-overridden" &&
      !hasUserSurface &&
      destination.allowTargetWithoutUserSurface !== true
    ) {
      throw new ServiceCommandError("ASSISTANT_REQUIRED");
    }

    // The endpoint-collision pre-flight is gone with paired endpoints. A
    // downstream tool server is keyed by URL, and a channel's runtime URL is
    // minted per channel, so two services can no longer collide on a shared
    // knowledge space's endpoint. The provisioner keeps a same-URL guard as a
    // double-publish race check.
  }

  // ONE channel per connection: the vendor registers the server GLOBALLY, so
  // a second publish into the same connection must extend the existing
  // channel's reach — enabling the new space/assistant under the one
  // registration — never mint a sibling grant and a look-alike registration
  // ("Ladan · Filanalys (2)"). Spaces and assistants are enablements on the
  // channel, which is exactly the vendor's own model.
  if (destination.kind === "integration") {
    const liveManaged = existing.channels.filter(
      (entry) => !entry.grantRevoked && entry.mode === "managed_integration",
    );
    const managedBindings = await findBindingsForGrants(liveManaged.map((c) => c.apiKeyId));
    const reuse = managedBindings.find(
      (b) =>
        b.targetType === destination.target.type &&
        b.connectionId === destination.target.connectionId,
    );
    if (reuse) {
      const channelRow = liveManaged.find((entry) => entry.apiKeyId === reuse.apiKeyId)!;
      await withAudit(
        {
          action: "admin.service.enable_channel_surface",
          ...actorFields(authz),
          targetType: "service",
          targetId: existing.id,
          params: {
            slug,
            apiKeyId: reuse.apiKeyId,
            destination: { kind: destination.kind, target: destination.target },
          },
        },
        async () => {
          await attemptChannelOperation(existing.id, reuse.apiKeyId, "sync", async () =>
            provisionGrantToTargetCore({ apiKeyId: reuse.apiKeyId, target: destination.target }),
          );
          // Per-space acknowledgment: enabling a NEW space extends who can
          // reach the service, and the operator confirmed exactly that.
          await stampSpaceAcknowledgment(channelRow.id, destination.target, authz.actorRef);
        },
      );
      // The remedy-clears-its-warning rule applies here too: the enable just
      // changed the destination, so the cached upstream verdict is stale.
      const enabledBinding = await findBindingForGrant(reuse.apiKeyId);
      if (enabledBinding) {
        await resolveChannelUpstream(authz, enabledBinding, { force: true, sweep: false }).catch(
          () => {},
        );
      }
      await saveServiceSetupState(existing.id, null);
      return { detail: await requireService(slug), credential: null };
    }
  }

  const label =
    input.label ??
    (destination.kind === "integration"
      ? `${destination.presentation.integrationLabel} · ${destination.presentation.destinationLabel}`
      : destination.kind === "public_mcp"
        ? "Public MCP"
        : "MCP");
  const grant = await createApiKeyCommand(authz, {
    name: `${existing.name} · ${label}`,
    collections: declaredIds,
    capabilities: existing.capabilityScope as NonNullable<ApiKeyCreateInput["capabilities"]>,
    // The service's declared avgränsning is channel-borne policy from birth —
    // a fresh channel must not serve the whole corpus until the first sync.
    knowledgeTags: existing.knowledgeTags ?? null,
    origin: "service",
    groupLabel: existing.name,
  });

  const { channelRef } = await withAudit(
    {
      action: "admin.service.publish_channel",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: {
        slug,
        apiKeyId: grant.id,
        label,
        destination:
          destination.kind === "integration"
            ? { kind: destination.kind, target: destination.target }
            : { kind: destination.kind },
      },
    },
    async () => {
      const attached = await attachServiceChannel(
        existing.id,
        grant.id,
        label,
        destination.kind === "integration" ? "managed_integration" : "direct_mcp",
        {
          credentialMode,
          ...(destination.kind === "integration"
            ? {
                publicationTarget: destination.target,
                publicationPresentation: destination.presentation,
              }
            : {}),
          accessAcknowledgedAt: new Date(),
          accessAcknowledgedBy: authz.actorRef,
        },
      );
      return { channelGrantId: grant.id, channelRef: attached.channelRef };
    },
  );

  let credential: ServicePublishCredential | null = null;
  if (destination.kind === "integration") {
    await attemptChannelOperation(existing.id, grant.id, "publish", async () =>
      provisionGrantToTargetCore({ apiKeyId: grant.id, target: destination.target }),
    );
    // Stamp the per-space acknowledgment on the reach row the provisioner just
    // recorded — the channel-level ack covers the first space by definition.
    const freshDetail = await requireService(slug);
    const attachedChannel = freshDetail.channels.find((entry) => entry.apiKeyId === grant.id);
    if (attachedChannel) {
      await stampSpaceAcknowledgment(attachedChannel.id, destination.target, authz.actorRef);
    }
  } else if (destination.kind === "public_mcp") {
    // Anonymous surface: the reveal is the URL alone. The grant's bearer is
    // deliberately NOT handed out — the grant is the enforcement row, not a
    // credential, and nothing should ever authenticate as it.
    credential = {
      apiKeyId: grant.id,
      cleartext: null,
      endpoints: [
        { slug: existing.slug, name: existing.name, mcpUrl: runtimeEndpointFor(channelRef) },
      ],
    };
  } else {
    // Inbound-only: nothing to provision. The reveal hands out ONE URL — the
    // channel's runtime endpoint — plus the bearer that opens it.
    credential = {
      apiKeyId: grant.id,
      cleartext: grant.cleartext,
      endpoints: [
        { slug: existing.slug, name: existing.name, mcpUrl: runtimeEndpointFor(channelRef) },
      ],
    };
  }
  await saveServiceSetupState(existing.id, null);
  return { detail: await requireService(slug), credential };
}

/**
 * Re-run a failed publication with the channel's recorded intent. Idempotent:
 * a channel whose downstream already exists just clears the stale error.
 */
export async function syncServiceChannelCommand(
  authz: AuthzContext,
  slug: string,
  apiKeyId: string,
): Promise<ServiceDetail> {
  authz.require("update", "Service");
  authz.require("manage", "ApiKey");
  const existing = await requireService(slug);
  const channel = existing.channels.find((entry) => entry.apiKeyId === apiKeyId);
  if (!channel) throw channelNotFound(apiKeyId, existing.name);
  if (channel.grantRevoked) {
    throw channelRevoked(channel.label);
  }
  const target = channel.publicationTarget;
  if (!target) {
    throw new ServiceCommandError(
      "CHANNEL_TARGET_MISSING",
      { channel: channel.label },
      `channel "${channel.label}" has no recorded destination to retry`,
    );
  }

  return withAudit(
    {
      action: "admin.service.sync_channel",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug, apiKeyId },
    },
    async () => {
      const binding = await findBindingForGrant(apiKeyId);
      if (binding) {
        // Already provisioned — the recorded failure is stale.
        await attemptChannelOperation(existing.id, apiKeyId, "sync", async () =>
          syncGrantProvisioningCore(apiKeyId),
        );
      } else {
        await attemptChannelOperation(existing.id, apiKeyId, "publish", async () =>
          provisionGrantToTargetCore({ apiKeyId, target }),
        );
      }
      // The remedy must clear the warning it fixed: a re-sync that reattached
      // the wiring would otherwise keep serving the stored fault for the cache
      // TTL. Probe-only (no sweep) and best-effort — a slow destination must
      // not fail a sync that already succeeded.
      const synced = await findBindingForGrant(apiKeyId);
      if (synced) {
        await resolveChannelUpstream(authz, synced, { force: true, sweep: false }).catch(() => {});
      }
      return requireService(slug);
    },
  );
}

/**
 * Unpublish a channel — mode-aware, so no half-dead residue is left behind:
 *
 *  - `managed_integration`: tear down the downstream provisioning, revoke the
 *    dedicated grant, detach the channel. A teardown failure keeps the channel
 *    (with the error recorded) so the operation stays retryable.
 *  - `direct_mcp`: nothing is provisioned — revoke the grant and detach.
 */
export async function unpublishServiceChannelCommand(
  authz: AuthzContext,
  slug: string,
  apiKeyId: string,
): Promise<ServiceDetail> {
  authz.require("update", "Service");
  authz.require("manage", "ApiKey");
  const existing = await requireService(slug);
  const channel = existing.channels.find((entry) => entry.apiKeyId === apiKeyId);
  if (!channel) throw channelNotFound(apiKeyId, existing.name);

  return withAudit(
    {
      action: "admin.service.unpublish_channel",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug, apiKeyId, mode: channel.mode },
    },
    async () => {
      const binding = await findBindingForGrant(apiKeyId);
      if (binding) {
        try {
          await unprovisionGrantFromTargetCore(apiKeyId);
        } catch (error) {
          await updateServiceChannel(existing.id, apiKeyId, {
            lastOperation: "unpublish",
            lastOperationAttemptAt: new Date(),
            lastOperationError: truncateError(error),
          });
          throw error;
        }
      }
      const grant = await loadApiKeyWithScope(apiKeyId);
      if (grant && grant.revokedAt === null) {
        await revokeApiKey(apiKeyId);
      }
      await detachServiceChannel(existing.id, apiKeyId);
      return requireService(slug);
    },
  );
}

/**
 * Rotate a channel's credential — mode-aware, because "rotate" means something
 * different per channel:
 *
 *  - `direct_mcp`: the bearer lives with an external client the operator
 *    configures by hand — rotate the grant and return the one-time cleartext.
 *  - `managed_integration`: the bearer is INSTALLED in the destination; a raw
 *    rotation would silently break it. Refresh by re-provisioning the recorded
 *    destination — the provisioner rotates and installs the new bearer. No
 *    cleartext to show.
 */
export async function rotateServiceChannelCommand(
  authz: AuthzContext,
  slug: string,
  apiKeyId: string,
): Promise<{ detail: ServiceDetail; cleartext: string | null }> {
  authz.require("update", "Service");
  authz.require("manage", "ApiKey");
  const existing = await requireService(slug);
  const channel = existing.channels.find((entry) => entry.apiKeyId === apiKeyId);
  if (!channel) throw channelNotFound(apiKeyId, existing.name);
  if (channel.grantRevoked) {
    throw channelRevoked(channel.label);
  }
  return withAudit(
    {
      action: "admin.service.rotate_channel",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug, apiKeyId, mode: channel.mode },
    },
    async () => {
      // An anonymous channel's grant is an internal enforcement row — its
      // bearer is ignored on the channel itself but would authenticate on any
      // remaining api_key endpoint, so its cleartext must never be revealed.
      if (channel.credentialMode === "none") {
        throw new ServiceCommandError(
          "ROTATION_UNAVAILABLE",
          { channel: channel.label },
          `channel "${channel.label}" is a public (anonymous) channel — its internal bearer is never revealed, so there is nothing to rotate`,
        );
      }
      if (channel.mode === "direct_mcp") {
        const rotated = await rotateApiKey(apiKeyId);
        if (!rotated) throw new Error(`api_key ${apiKeyId} not found`);
        return { detail: await requireService(slug), cleartext: rotated.cleartext };
      }
      // Managed integration: re-provision the recorded destination. The
      // attempt is stamped on the channel like every external operation; a
      // failure lands the service in Attention with a retryable error.
      const outcome = await attemptChannelOperation(existing.id, apiKeyId, "sync", async () =>
        syncGrantProvisioningCore(apiKeyId),
      );
      if (!outcome.ok) {
        throw new ServiceCommandError(
          "CHANNEL_OPERATION_FAILED",
          { channel: channel.label, error: outcome.error },
          `managed channel "${channel.label}" could not be rotated and re-installed: ${outcome.error}`,
        );
      }
      return { detail: await requireService(slug), cleartext: null };
    },
  );
}

/**
 * Toggle REST intake on a direct-MCP channel: the channel's bearer becomes
 * valid on the push-ingestion REST surface (`/api/sources/{id}/documents*`),
 * assigned to push sources feeding the service's knowledge. This is the
 * sanctioned path for surface changes on a service-owned grant — the generic
 * grant commands reject them (`GRANT_SERVICE_OWNED`).
 *
 * Only `api_key`-credential channels qualify: an SSO or public channel's
 * bearer is never distributed, so a REST surface on it would be unreachable
 * (public) or a credential leak (SSO).
 */
export async function setServiceChannelRestIntakeCommand(
  authz: AuthzContext,
  slug: string,
  input: ServiceChannelRestIntake,
): Promise<ServiceDetail> {
  authz.require("update", "Service");
  authz.require("manage", "ApiKey");
  const existing = await requireService(slug);
  const channel = existing.channels.find((entry) => entry.apiKeyId === input.apiKeyId);
  if (!channel) throw channelNotFound(input.apiKeyId, existing.name);
  if (channel.grantRevoked) throw channelRevoked(channel.label);
  if (channel.credentialMode !== "api_key") {
    throw new ServiceCommandError(
      "CHANNEL_MODE_INCOMPATIBLE",
      { channel: channel.label },
      `channel "${channel.label}" does not use a distributable bearer (${channel.credentialMode}) — REST intake needs an api_key channel`,
    );
  }
  if (input.enabled && !(existing.capabilityScope ?? []).includes("ingest")) {
    throw new ServiceCommandError(
      "REST_INTAKE_REQUIRES_INGEST",
      {},
      "REST intake requires the service to declare the `ingest` capability — the push API rejects the bearer without it",
    );
  }

  const declaredIds = existing.collections.map((c) => c.collectionId);
  let dataSourceIds: string[] = [];
  if (input.enabled) {
    // The assignable universe is the push sources feeding the service's
    // knowledge — an explicit pick outside it would widen past the declaration.
    const pushSources =
      declaredIds.length > 0
        ? await db
            .select({ id: dataSource.id, name: dataSource.name })
            .from(dataSource)
            .where(and(eq(dataSource.kind, "push"), inArray(dataSource.collectionId, declaredIds)))
        : [];
    if (input.dataSourceIds) {
      const known = new Map(pushSources.map((s) => [s.id, s.name]));
      for (const id of input.dataSourceIds) {
        if (!known.has(id)) {
          throw new ServiceCommandError(
            "REST_INTAKE_SOURCE_OUT_OF_SCOPE",
            { source: id },
            `push source ${id} does not feed any of this service's knowledge spaces`,
          );
        }
      }
      dataSourceIds = input.dataSourceIds;
    } else {
      dataSourceIds = pushSources.map((s) => s.id);
    }
  }

  return withAudit(
    {
      action: "admin.service.set_channel_rest_intake",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: {
        slug,
        apiKeyId: input.apiKeyId,
        enabled: input.enabled,
        dataSourceIds,
      },
    },
    async () => {
      await setApiKeyScope(input.apiKeyId, {
        surfaces: input.enabled ? ["mcp", "rest"] : ["mcp"],
      });
      await setApiKeyDataSources(input.apiKeyId, dataSourceIds);
      return (await loadServiceBySlug(slug))!;
    },
  );
}

/**
 * The "Direct access" quick create — one call composing the existing cores:
 * draft → attach knowledge → declare capabilities → publish a direct-MCP
 * channel. Every gate the builder enforces still runs (publish gates,
 * caller-ceiling attenuation, audit per step); this skips steps, not checks.
 * Returns the show-once credential like a manual publish.
 *
 * Management-MCP only (`create_direct_service`): the operator UI deliberately
 * has no express door — the builder covers the same path with direct MCP as
 * its destination default — so scripts are this command's one consumer.
 */
export async function createDirectServiceCommand(
  authz: AuthzContext,
  input: ServiceDirectCreate,
): Promise<ServicePublishResult> {
  authz.require("create", "Service");
  authz.require("manage", "ApiKey");
  const draft = await createServiceDraftCommand(authz, { name: input.name });
  for (const collectionId of input.collectionIds) {
    await attachServiceCollectionCommand(authz, draft.slug, { collectionId });
  }
  if (input.capabilities) {
    await updateServiceCommand(authz, draft.slug, { capabilities: input.capabilities });
  }
  return publishServiceChannelCommand(authz, draft.slug, {
    destination: { kind: "direct_mcp" },
    acknowledgeAccess: input.acknowledgeAccess,
  });
}

/** One collection row in a channel diagnosis, with the reason it is (un)reachable. */
export type ChannelDiagnosisCollection = {
  collectionId: string;
  name: string;
  reachable: boolean;
  /** `ok` | `abacNarrowed` (bindings dropped it for this subject) | `clampedEmpty` (explicit empty ceiling). */
  reason: "ok" | "abacNarrowed" | "clampedEmpty";
};

export type ChannelDiagnosis = {
  channel: { label: string; mode: string; credentialMode: string; revoked: boolean };
  surfaces: string[];
  /** Effective capability scope (null = every implicit bundle). */
  capabilities: string[] | null;
  knowledgeTags: string[] | null;
  abacActive: boolean;
  unmappedUserAccess: string;
  collections: ChannelDiagnosisCollection[];
  /**
   * What this channel actually RUNS on: the service's runtime policy resolved
   * against the current deployment defaults, plus how many axes the service
   * overrides. A null model here is why a tool is missing from the surface, so
   * the diagnosis answers "where did my audio tools go?" as well as "what can
   * this reach?".
   */
  runtime: RuntimeToolModels & { overrides: number };
  /** Set when a probe bearer was supplied. */
  probe?: {
    recognised: boolean;
    thisChannel: boolean;
    /** The owning service of the probed bearer's channel, when any. */
    serviceSlug: string | null;
  };
};

/**
 * Read-only diagnosis of a channel's effective access — resolves the ceiling
 * exactly as the wire does (`resolveApiKeyGrant` → ABAC narrowing), optionally
 * for a simulated end-user subject, and optionally identifies which channel a
 * presented bearer belongs to. No mutation, no audit.
 */
export async function diagnoseServiceChannelCommand(
  authz: AuthzContext,
  slug: string,
  input: ServiceChannelDiagnose,
): Promise<ChannelDiagnosis> {
  authz.require("read", "Service");
  authz.require("manage", "ApiKey");
  const existing = await requireService(slug);
  const channel = existing.channels.find((entry) => entry.apiKeyId === input.apiKeyId);
  if (!channel) throw channelNotFound(input.apiKeyId, existing.name);

  const scope = await loadApiKeyWithScope(input.apiKeyId);
  const grant = await resolveApiKeyGrant(input.apiKeyId);
  if (!scope || !grant) throw channelNotFound(input.apiKeyId, existing.name);

  const [resolvedRuntime, declaredPolicy] = await Promise.all([
    resolveServiceRuntimePolicy(existing.id),
    loadServiceRuntimePolicy(existing.id),
  ]);

  const subject: CallerIdentity | null = input.subject
    ? {
        sub: "diagnosis-simulator",
        email: null,
        name: null,
        preferredUsername: null,
        issuer: "urn:ladan:diagnosis",
        scopes: [],
        roles: input.subject.roles,
        groups: input.subject.groups,
        tenant: null,
        assurance: "verified",
        source: "oauth",
        raw: {},
      }
    : null;
  const narrowed = await narrowCollectionCeilingForSubject(grant, grant.ceiling, subject);

  const reachableIds = new Set(
    narrowed.collectionIds ?? existing.collections.map((c) => c.collectionId),
  );
  const clampedEmpty = narrowed.collectionIds !== null && narrowed.collectionIds.length === 0;
  const collections: ChannelDiagnosisCollection[] = existing.collections.map((c) => {
    const reachable = reachableIds.has(c.collectionId);
    return {
      collectionId: c.collectionId,
      name: c.name,
      reachable,
      reason: reachable ? "ok" : clampedEmpty ? "clampedEmpty" : "abacNarrowed",
    };
  });

  let probe: ChannelDiagnosis["probe"];
  if (input.probeBearer) {
    const resolved = await resolveApiKey(input.probeBearer);
    if (!resolved) {
      probe = { recognised: false, thisChannel: false, serviceSlug: null };
    } else {
      const owner = await findServiceForGrant(resolved.apiKeyId);
      probe = {
        recognised: true,
        thisChannel: resolved.apiKeyId === input.apiKeyId,
        serviceSlug: owner?.slug ?? null,
      };
    }
  }

  return {
    channel: {
      label: channel.label,
      mode: channel.mode,
      credentialMode: channel.credentialMode,
      revoked: channel.grantRevoked,
    },
    surfaces: scope.surfaces,
    capabilities: grant.ceiling.capabilities,
    knowledgeTags: grant.ceiling.knowledgeTags ?? null,
    abacActive: grant.bindings.length > 0,
    unmappedUserAccess: grant.unmappedUserAccess,
    collections,
    runtime: { ...resolvedRuntime, overrides: countPolicyOverrides(declaredPolicy) },
    ...(probe ? { probe } : {}),
  };
}

/**
 * Enable, update, or disable (`config: null`) the service's DCAT surface
 * (`/dcat/{serviceSlug}/…` over the declared knowledge spaces). Enabling
 * backfills the change log for those collections so the feed is complete from
 * day one. Anonymous harvesting additionally requires a live public (`none`)
 * channel — stated here, enforced by the resolver per request.
 */
export async function setServiceDcatCommand(
  authz: AuthzContext,
  slug: string,
  config: DcatEndpointConfig | null,
): Promise<ServiceDetail> {
  authz.require("update", "Service");
  const existing = await requireService(slug);
  return withAudit(
    {
      action: "admin.service.set_dcat",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug, enabled: config !== null },
    },
    async () => {
      await db.update(service).set({ dcat: config }).where(eq(service.id, existing.id));
      if (config) {
        await seedDcatChangelogForCollections(existing.collections.map((c) => c.collectionId));
      }
      return (await loadServiceBySlug(slug))!;
    },
  );
}

/** The service's declared runtime policy, plus what it resolves to right now. */
export async function getServiceRuntimePolicyCommand(
  authz: AuthzContext,
  slug: string,
): Promise<{ declared: ServiceRuntimePolicy; resolved: RuntimeToolModels; overrides: number }> {
  authz.require("read", "Service");
  const existing = await requireService(slug);
  const [declared, resolved] = await Promise.all([
    loadServiceRuntimePolicy(existing.id),
    resolveServiceRuntimePolicy(existing.id),
  ]);
  return { declared, resolved, overrides: countPolicyOverrides(declared) };
}

/**
 * Declare which models and retrieval settings this service's channels run on.
 *
 * Gated on `manage ApiKey` as well as `update Service`: the change takes effect
 * on every live channel the moment it is saved, so it is a change to what the
 * service SERVES, not just to how it is described.
 *
 * The patch is per-axis — an omitted axis keeps its current declaration, so a
 * caller can pin a reranker without restating the rest.
 */
export async function setServiceRuntimePolicyCommand(
  authz: AuthzContext,
  slug: string,
  input: ServiceRuntimePolicyInput,
): Promise<ServiceRuntimePolicy> {
  authz.require("update", "Service");
  authz.require("manage", "ApiKey");
  const existing = await requireService(slug);
  return withAudit(
    {
      action: "admin.service.set_runtime_policy",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug, ...input },
    },
    async () => {
      const current = await loadServiceRuntimePolicy(existing.id);
      const next: ServiceRuntimePolicy = {
        completion: input.completion
          ? { mode: input.completion.mode, modelId: input.completion.modelId ?? null }
          : current.completion,
        transcription: input.transcription
          ? { mode: input.transcription.mode, modelId: input.transcription.modelId ?? null }
          : current.transcription,
        groundedness: input.groundedness
          ? { mode: input.groundedness.mode, modelId: input.groundedness.modelId ?? null }
          : current.groundedness,
        rerank: input.rerank
          ? { mode: input.rerank.mode, modelId: input.rerank.modelId ?? null }
          : current.rerank,
        authorityFloor:
          input.authorityFloor !== undefined ? input.authorityFloor : current.authorityFloor,
        noMix: input.noMix ?? current.noMix,
        groundednessSamplePercent:
          input.groundednessSamplePercent !== undefined
            ? input.groundednessSamplePercent
            : current.groundednessSamplePercent,
        resultUi: input.resultUi !== undefined ? input.resultUi : current.resultUi,
      };
      await assertFloorNotLowered(authz, next.authorityFloor);
      await validateServiceRuntimePolicy(existing.id, next);
      return saveServiceRuntimePolicy(existing.id, next);
    },
  );
}

/** Drop every override — back to deployment defaults on every axis. */
export async function clearServiceRuntimePolicyCommand(
  authz: AuthzContext,
  slug: string,
): Promise<ServiceRuntimePolicy> {
  authz.require("update", "Service");
  authz.require("manage", "ApiKey");
  const existing = await requireService(slug);
  return withAudit(
    {
      action: "admin.service.clear_runtime_policy",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug },
    },
    async () => {
      await clearServiceRuntimePolicy(existing.id);
      return INHERITED_POLICY;
    },
  );
}

/**
 * Authority-floor attenuation. The floor is a Biba integrity level, so it
 * attenuates in the OPPOSITE direction from every reach axis: a delegated
 * caller may RAISE a floor, never lower it. Clearing a floor is the lowest
 * setting of all, so it counts as lowering.
 *
 * The caller's own floor is the one its service declares — the floor is service
 * policy, so a grant that is not a service channel inherits none and this is a
 * no-op. Operators (UI) are unrestricted, exactly like the reach ceiling.
 */
async function assertFloorNotLowered(
  authz: AuthzContext,
  childFloor: AuthorityTier | null,
): Promise<void> {
  if (authz.actorKind !== "api-key" || !authz.actorRef) return;
  const owner = await findServiceForGrant(authz.actorRef);
  if (!owner) return;
  const parentFloor = (await loadServiceRuntimePolicy(owner.serviceId)).authorityFloor;
  if (!parentFloor) return;
  if (!childFloor || compareTier(childFloor, parentFloor) < 0) {
    throw new ServiceCommandError(
      "RUNTIME_POLICY_FLOOR_LOWERED",
      { floor: parentFloor },
      `the calling grant's service fixes an authority floor of "${parentFloor}" — a delegated caller may raise a floor, never lower it`,
    );
  }
}

/**
 * Operator sign-off on a migrated service: purpose, audience, access, and
 * destination have been reviewed. Lifts the `migrationUnreviewed` attention.
 */
export async function confirmServiceMigrationCommand(
  authz: AuthzContext,
  slug: string,
): Promise<ServiceRow> {
  authz.require("update", "Service");
  const existing = await requireService(slug);
  if (existing.origin !== "migrated") {
    throw new ServiceCommandError(
      "MIGRATION_NOT_APPLICABLE",
      { service: existing.name },
      `service "${slug}" was not migrated — nothing to review`,
    );
  }
  if (!existing.purpose?.trim() || existing.purpose.startsWith("Importerad från åtkomsten")) {
    throw new ServiceCommandError("MIGRATION_PURPOSE_REQUIRED");
  }
  if (!existing.audience?.trim()) {
    throw new ServiceCommandError("MIGRATION_AUDIENCE_REQUIRED");
  }
  if (existing.channels.length !== 1) {
    throw new ServiceCommandError("MIGRATION_AMBIGUOUS_DELIVERY");
  }
  const channel = existing.channels[0]!;
  if (
    channel.mode === "managed_integration" &&
    !ProvisionTargetSchema.safeParse(channel.publicationTarget).success
  ) {
    throw new ServiceCommandError("MIGRATION_DESTINATION_REQUIRED");
  }
  if (
    channel.mode === "managed_integration" &&
    channel.publicationTarget &&
    resolveServiceAccessBoundaryGuidance(channel.publicationTarget)?.kind ===
      "external-membership" &&
    !channel.accessAcknowledgedAt
  ) {
    throw new ServiceCommandError("MIGRATION_ACCESS_ACK_REQUIRED");
  }
  return withAudit(
    {
      action: "admin.service.confirm_migration",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug },
    },
    async () => {
      const row = await updateService(existing.id, {
        migrationReviewedAt: new Date(),
        migrationReviewedBy: authz.actorRef,
      });
      if (!row) throw serviceNotFound(slug);
      return row;
    },
  );
}

// ---------------------------------------------------------------------------
// Legacy adoption — the migration inbox and the idempotent auto-migration.
// ---------------------------------------------------------------------------

export type ServiceMigrationInbox = {
  /** Safe to import automatically (non-empty explicit scope, one channel mode). */
  eligible: {
    apiKeyId: string;
    name: string;
    collections: { id: string; name: string }[];
    channels: ServiceCandidate["channels"];
  }[];
  /** Needs an operator: the reasons name exactly what blocks adoption. */
  blocked: {
    apiKeyId: string;
    name: string;
    reasons: MigrationBlockReason[];
    channels: ServiceCandidate["channels"];
  }[];
};

/**
 * Classify every live, not-yet-adopted candidate for migration. Read-only —
 * the same projection either the auto-migration or the inbox UI acts on.
 */
export async function listServiceMigrationInboxCommand(
  authz: AuthzContext,
): Promise<ServiceMigrationInbox> {
  authz.require("read", "Service");
  const { candidates } = await loadServiceCandidates();
  const inbox: ServiceMigrationInbox = { eligible: [], blocked: [] };
  for (const candidate of candidates) {
    const grant = await loadApiKeyWithScope(candidate.apiKeyId);
    if (!grant || grant.revokedAt !== null) continue;
    const verdict = classifyForMigration(candidate, grant.capabilities);
    if (verdict.eligible) {
      inbox.eligible.push({
        apiKeyId: candidate.apiKeyId,
        name: candidate.name,
        collections: candidate.collections.map((c) => ({ id: c.id, name: c.name })),
        channels: candidate.channels,
      });
    } else {
      inbox.blocked.push({
        apiKeyId: candidate.apiKeyId,
        name: candidate.name,
        reasons: verdict.reasons,
        channels: candidate.channels,
      });
    }
  }
  return inbox;
}

/**
 * Idempotent auto-migration: create a `migrated` service for every safe
 * candidate. The grant, its token, and its downstream binding are preserved
 * untouched — only declaration rows are written. A managed channel's
 * publication intent is backfilled from the recorded binding so retry /
 * unpublish / destination display work from day one. Each adopted grant lands
 * one `admin.service.adopt_grant` audit row; the service stays in `attention`
 * until an operator confirms the review.
 */
export async function migrateEligibleServicesCommand(
  authz: AuthzContext,
): Promise<{ migrated: { apiKeyId: string; slug: string }[] }> {
  authz.require("create", "Service");
  authz.require("manage", "ApiKey");
  const inbox = await listServiceMigrationInboxCommand(authz);
  const migrated: { apiKeyId: string; slug: string }[] = [];

  for (const entry of inbox.eligible) {
    // Idempotency backstop: the projection already excludes adopted grants,
    // but re-check under the write to survive concurrent runs.
    if (await findServiceForGrant(entry.apiKeyId)) continue;
    const grant = await loadApiKeyWithScope(entry.apiKeyId);
    if (!grant || grant.revokedAt !== null) continue;
    const verdict = classifyForMigration(
      // Re-derive against the freshly loaded grant scope.
      {
        ...entry,
        groupLabel: null,
        state: "active",
        collections: entry.collections.map((c) => ({ ...c, slug: "" })),
        unrestricted: grant.collectionIds === null,
        needsReview: [],
      },
      grant.capabilities,
    );
    if (!verdict.eligible) continue;

    const slug = await uniqueServiceSlug(slugify(grant.name, "tjanst"));
    const binding = await findBindingForGrant(entry.apiKeyId);
    const publicationTarget: ProvisionGrantTarget | null =
      verdict.mode === "managed_integration" && binding ? targetFromBinding(binding) : null;

    await withAudit(
      {
        action: "admin.service.adopt_grant",
        ...actorFields(authz),
        targetType: "service",
        resolveTargetId: (r: { serviceId: string }) => r.serviceId,
        params: {
          apiKeyId: entry.apiKeyId,
          slug,
          mode: verdict.mode,
          collections: grant.collectionIds ?? [],
        },
      },
      async () => {
        const row = await createService({
          slug,
          name: grant.name,
          // Neutral imported purpose — the review step replaces it with the
          // operator's own words. Swedish: purpose is operator content.
          purpose: `Importerad från åtkomsten "${grant.name}" — granska och beskriv tjänstens syfte.`,
          capabilities: verdict.capabilities,
          // Adoption declares the service FROM the grant, so it must inherit the
          // grant's avgränsning too. Without this the service lands with no
          // slice while the grant still carries one, and the first `syncServiceChannels`
          // pushes that NULL back down and silently widens the grant's reach.
          knowledgeTags: grant.knowledgeTags,
          origin: "migrated",
        });
        for (const collectionId of grant.collectionIds ?? []) {
          await attachServiceCollection(row.id, collectionId);
        }
        await attachServiceChannel(row.id, entry.apiKeyId, grant.name, verdict.mode, {
          publicationTarget,
          publicationPresentation: publicationTarget
            ? {
                integrationLabel: binding?.targetType ?? "Integration",
                destinationLabel:
                  binding?.targetMeta?.spaceName ?? binding?.targetRef ?? grant.name,
                ...(binding?.targetMeta?.assistantName
                  ? { surfaceLabel: binding.targetMeta.assistantName }
                  : {}),
              }
            : null,
        });
        return { serviceId: row.id };
      },
    );
    migrated.push({ apiKeyId: entry.apiKeyId, slug });

    const adopted = await loadServiceBySlug(slug);
    if (!adopted) continue;
    // Managed deliveries re-sync immediately: the provisioner swaps the
    // installed URL to the channel's runtime endpoint (`/mcp/runtime/{ref}`),
    // so adoption is a zero-touch cutover for Eneo/OpenWebUI. Best-effort —
    // a failure lands on the channel row as a retryable operation error.
    if (verdict.mode === "managed_integration" && binding) {
      await attemptChannelOperation(adopted.id, entry.apiKeyId, "sync", () =>
        syncGrantProvisioningCore(entry.apiKeyId),
      );
    }
  }

  return { migrated };
}

/**
 * One publish attempt against the persisted intent: stamp the attempt, call
 * the provisioner, record success (error cleared) or failure (error kept).
 * Never throws — the channel row is the source of truth for the outcome, and
 * the caller decides whether a failed attempt is returned as state or thrown.
 */
type ChannelOperationOutcome = { ok: true } | { ok: false; error: string };

/**
 * Mark the enabled space's reach row acknowledged. Existing-mode targets name
 * the space; create-mode leaves it to the newest unacknowledged space row the
 * provisioner just recorded. No-ops for vendors without space enablements.
 */
async function stampSpaceAcknowledgment(
  channelId: string,
  target: ProvisionGrantTarget,
  actorRef: string | null,
): Promise<void> {
  const rows = await listEnablements(channelId);
  const spaceRows = rows.filter((row) => row.kind === "space");
  const targetSpaceRef =
    target.type === "eneo" && target.space.mode === "existing" ? target.space.spaceId : null;
  const row = targetSpaceRef
    ? spaceRows.find((entry) => entry.targetRef === targetSpaceRef)
    : spaceRows.filter((entry) => !entry.acknowledgedAt).at(-1);
  if (row && !row.acknowledgedAt) {
    await upsertEnablement({
      channelId,
      kind: "space",
      targetRef: row.targetRef,
      acknowledgedAt: new Date(),
      acknowledgedBy: actorRef,
    });
  }
}

async function attemptChannelOperation(
  serviceId: string,
  apiKeyId: string,
  operation: "publish" | "sync",
  run: () => Promise<unknown>,
): Promise<ChannelOperationOutcome> {
  await updateServiceChannel(serviceId, apiKeyId, {
    lastOperation: operation,
    lastOperationAttemptAt: new Date(),
  });
  try {
    await run();
    await updateServiceChannel(serviceId, apiKeyId, { lastOperationError: null });
    return { ok: true };
  } catch (error) {
    const message = truncateError(error);
    await updateServiceChannel(serviceId, apiKeyId, {
      lastOperationError: message,
    });
    return { ok: false, error: message };
  }
}

function assertChannelModeCompatible(
  mode: ServiceAttachChannel["mode"],
  grant: NonNullable<Awaited<ReturnType<typeof loadApiKeyWithScope>>>,
  relationships: {
    binding: Awaited<ReturnType<typeof findBindingForGrant>>;
  },
): void {
  const hasMcp = grant.surfaces.includes("mcp");
  const compatible =
    mode === "managed_integration"
      ? hasMcp && relationships.binding !== null
      : hasMcp && relationships.binding === null;
  if (compatible) return;
  throw new ServiceCommandError(
    "CHANNEL_MODE_INCOMPATIBLE",
    { channel: grant.name, mode },
    `grant "${grant.name}" is incompatible with channel mode ${mode}`,
  );
}

function targetFromBinding(binding: Awaited<ReturnType<typeof findBindingForGrant>>) {
  if (!binding) return null;
  if (binding.targetType === "eneo") {
    return {
      type: "eneo" as const,
      connectionId: binding.connectionId,
      space: { mode: "existing" as const, spaceId: binding.targetRef },
      ...(binding.targetMeta?.assistantId
        ? {
            assistant: {
              mode: "existing" as const,
              assistantId: binding.targetMeta.assistantId,
            },
          }
        : {}),
    };
  }
  return {
    type: "openwebui" as const,
    connectionId: binding.connectionId,
    model: { mode: "existing" as const, modelId: binding.targetRef },
  };
}

function truncateError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 1000);
}

async function uniqueServiceSlug(base: string): Promise<string> {
  // System-mount slugs (management, grounding) are reserved: services share
  // the /dcat/{slug} namespace with the mounts and resolve FIRST there, so a
  // service named after a mount would shadow its data catalog.
  const { getSystemMount } = await import("@/lib/mcp/system-mounts");
  let candidate = base;
  for (
    let n = 2;
    getSystemMount(candidate) !== null || (await loadServiceBySlug(candidate));
    n += 1
  ) {
    candidate = `${base}-${n}`;
  }
  return candidate;
}

async function uniqueCollectionSlug(base: string): Promise<string> {
  let candidate = base;
  for (let n = 2; await loadCollectionBySlug(candidate); n += 1) {
    candidate = `${base}-${n}`;
  }
  return candidate;
}

async function requireService(slug: string): Promise<ServiceDetail> {
  const detail = await loadServiceBySlug(slug);
  if (!detail) throw serviceNotFound(slug);
  return detail;
}

function serviceNotFound(slug: string): ServiceCommandError {
  return new ServiceCommandError(
    "SERVICE_NOT_FOUND",
    { service: slug },
    `service "${slug}" not found`,
  );
}

function grantNotFound(id: string): ServiceCommandError {
  return new ServiceCommandError("GRANT_NOT_FOUND", { grant: id }, `api key ${id} not found`);
}

function grantRevoked(name: string): ServiceCommandError {
  return new ServiceCommandError("GRANT_REVOKED", { grant: name }, `grant "${name}" is revoked`);
}

function channelNotFound(apiKeyId: string, service: string): ServiceCommandError {
  return new ServiceCommandError(
    "CHANNEL_NOT_FOUND",
    { grant: apiKeyId, service },
    `no channel for grant ${apiKeyId} on service "${service}"`,
  );
}

function channelRevoked(label: string): ServiceCommandError {
  return new ServiceCommandError(
    "CHANNEL_REVOKED",
    { channel: label },
    `channel "${label}" is revoked — publish a new channel instead`,
  );
}

/** Full-replace the collection ceiling on every live channel owned by a service. */
async function syncServiceChannels(authz: AuthzContext, serviceId: string): Promise<void> {
  const detail = await loadServiceById(serviceId);
  if (!detail) return;
  const collectionIds = detail.collections.map((collection) => collection.collectionId);
  for (const channel of detail.channels) {
    const grant = await loadApiKeyWithScope(channel.apiKeyId);
    if (!grant || grant.revokedAt !== null) continue;
    await setApiKeyScope(channel.apiKeyId, {
      collectionIds,
      capabilities: detail.capabilityScope,
      knowledgeTags: detail.knowledgeTags ?? null,
    });
    if (channel.mode === "managed_integration" && channel.publicationTarget) {
      await withAudit(
        {
          action: "admin.service.sync_channel",
          ...actorFields(authz),
          targetType: "service",
          targetId: serviceId,
          params: {
            slug: detail.slug,
            apiKeyId: channel.apiKeyId,
            trigger: "service_reconcile",
          },
        },
        async () =>
          attemptChannelOperation(serviceId, channel.apiKeyId, "sync", async () =>
            syncGrantProvisioningCore(channel.apiKeyId),
          ),
      );
    }
  }
}

/**
 * Upstream status for every provisioned channel of a service — "is what we
 * pushed still at the destination?".
 *
 * Separate from the drift axis on purpose (see
 * `src/lib/integrations/upstream-status.ts`): a detached MCP server changes
 * nothing about the grant, so only reading the remote finds it. Cached, so this
 * is safe on a page render; `force` is the operator's explicit re-check.
 */
export async function loadServiceChannelUpstreamCommand(
  authz: AuthzContext,
  slug: string,
  opts?: { force?: boolean },
): Promise<Record<string, ChannelUpstream>> {
  authz.require("read", "Service");
  authz.require("manage", "ApiKey");
  const existing = await requireService(slug);
  const bindings = await findBindingsForGrants(existing.channels.map((c) => c.apiKeyId));
  const statuses = await resolveChannelUpstreams(authz, bindings, opts);
  return Object.fromEntries(statuses);
}

/** Re-read ONE channel's destination now, bypassing the cache. */
export async function checkServiceChannelUpstreamCommand(
  authz: AuthzContext,
  slug: string,
  apiKeyId: string,
): Promise<ChannelUpstream> {
  authz.require("read", "Service");
  authz.require("manage", "ApiKey");
  const existing = await requireService(slug);
  const channel = existing.channels.find((entry) => entry.apiKeyId === apiKeyId);
  if (!channel) throw channelNotFound(apiKeyId, existing.name);
  const [binding] = await findBindingsForGrants([apiKeyId]);
  if (!binding) {
    // A direct-MCP channel has no destination to read — it serves its own
    // runtime endpoint. Not an error, just nothing upstream to check.
    return { state: "unknown", detail: null, checkedAt: null, fresh: false, sweep: null };
  }
  return resolveChannelUpstream(authz, binding, { force: true });
}

/**
 * Approve reach the upstream sweep found beyond the recorded destinations —
 * the operator's "yes, that attachment is intended". Adopting promotes the
 * discovered rows into the channel's recorded reach, so later sweeps stop
 * flagging them. The other remedy (removing the attachment) happens at the
 * destination, by the destination's own admins: Ladan never mutates a space
 * it does not own.
 */
export async function acknowledgeServiceChannelReachCommand(
  authz: AuthzContext,
  slug: string,
  input: { apiKeyId: string; refIds: string[] },
): Promise<ChannelUpstream> {
  authz.require("update", "Service");
  authz.require("manage", "ApiKey");
  const existing = await requireService(slug);
  const channel = existing.channels.find((entry) => entry.apiKeyId === input.apiKeyId);
  if (!channel) throw channelNotFound(input.apiKeyId, existing.name);
  const [binding] = await findBindingsForGrants([input.apiKeyId]);
  if (!binding) throw new Error("Channel has no recorded destination — nothing to acknowledge.");
  return withAudit(
    {
      action: "admin.service.acknowledge_channel_reach",
      ...actorFields(authz),
      targetType: "service",
      targetId: existing.id,
      params: { slug, apiKeyId: input.apiKeyId, refIds: input.refIds },
    },
    async () => adoptDiscoveredReach(binding, channel.id, input.refIds, authz.actorRef),
  );
}
