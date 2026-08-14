"use server";

import { revalidatePath } from "next/cache";
import { z } from "@/lib/openapi/zod";
import { authzFromSession } from "@/lib/auth/authz";
import {
  ServiceAcknowledgeChannelReachSchema,
  ServiceAdoptCandidateSchema,
  ServiceAttachChannelSchema,
  ServiceAttachCollectionSchema,
  ServiceChannelDiagnoseSchema,
  ServiceCreateDraftSchema,
  ServiceCreateFromSetupSchema,
  ServiceCreateSchema,
  ServiceProvisionKnowledgeSchema,
  ServicePublishChannelSchema,
  ServiceRuntimePolicySchema,
  ServiceSaveSetupStateSchema,
  ServiceSetContentDefaultSchema,
  ServiceUpdateSchema,
} from "@/lib/schemas/service";
import { AUTHORITY_TIERS, type AuthorityTier } from "@/lib/authority/tiers";
import { SENSITIVITY_LEVELS, type SensitivityLevel } from "@/lib/confidentiality/levels";
import {
  acknowledgeServiceChannelReachCommand,
  adoptServiceCandidateCommand,
  archiveServiceCommand,
  attachServiceChannelCommand,
  attachServiceCollectionCommand,
  confirmServiceMigrationCommand,
  createServiceCommand,
  createServiceDraftCommand,
  createServiceFromSetupCommand,
  diagnoseServiceChannelCommand,
  deleteServiceCommand,
  detachServiceChannelCommand,
  detachServiceCollectionCommand,
  migrateEligibleServicesCommand,
  provisionServiceKnowledgeCommand,
  publishServiceChannelCommand,
  rotateServiceChannelCommand,
  checkServiceChannelUpstreamCommand,
  syncServiceChannelCommand,
  saveServiceSetupStateCommand,
  clearServiceRuntimePolicyCommand,
  getServiceRuntimePolicyCommand,
  setServiceContentDefaultCommand,
  setServiceContentTagsCommand,
  setServiceRuntimePolicyCommand,
  unarchiveServiceCommand,
  unpublishServiceChannelCommand,
  updateServiceCommand,
  uploadServiceDocumentCommand,
} from "@/lib/commands/services";
import { withServiceErrorTranslation as translateServiceError } from "@/lib/services/error-i18n";

function revalidateServices(slug?: string) {
  revalidatePath("/");
  revalidatePath("/services");
  if (slug) revalidatePath(`/services/${slug}`);
}

export async function createServiceAction(input: unknown) {
  const created = await translateServiceError(async () =>
    createServiceCommand(await authzFromSession(), ServiceCreateSchema.parse(input)),
  );
  revalidateServices(created.slug);
  return created;
}

/** Read-only channel diagnosis — no mutation, no revalidation. */
export async function diagnoseServiceChannelAction(slug: string, input: unknown) {
  return translateServiceError(async () =>
    diagnoseServiceChannelCommand(
      await authzFromSession(),
      slug,
      ServiceChannelDiagnoseSchema.parse(input),
    ),
  );
}

export async function updateServiceAction(slug: string, input: unknown) {
  const updated = await translateServiceError(async () =>
    updateServiceCommand(await authzFromSession(), slug, ServiceUpdateSchema.parse(input)),
  );
  revalidateServices(slug);
  return updated;
}

/** Replace one service's content tags (the per-resource "Lägg till taggar" editor). */
export async function setServiceContentTagsAction(
  slug: string,
  tags: { key: string; label: string }[],
): Promise<{ tagged: number }> {
  const result = await translateServiceError(async () =>
    setServiceContentTagsCommand(await authzFromSession(), slug, tags),
  );
  revalidateServices(slug);
  revalidatePath("/tags");
  return result;
}

export async function archiveServiceAction(slug: string) {
  const archived = await translateServiceError(async () =>
    archiveServiceCommand(await authzFromSession(), slug),
  );
  revalidateServices(slug);
  return archived;
}

export async function unarchiveServiceAction(slug: string) {
  const unarchived = await translateServiceError(async () =>
    unarchiveServiceCommand(await authzFromSession(), slug),
  );
  revalidateServices(slug);
  return unarchived;
}

export async function deleteServiceAction(slug: string) {
  const result = await translateServiceError(async () =>
    deleteServiceCommand(await authzFromSession(), slug),
  );
  revalidateServices(slug);
  return result;
}

export async function attachServiceCollectionAction(slug: string, input: unknown) {
  const detail = await translateServiceError(async () =>
    attachServiceCollectionCommand(
      await authzFromSession(),
      slug,
      ServiceAttachCollectionSchema.parse(input),
    ),
  );
  revalidateServices(slug);
  return detail;
}

export async function detachServiceCollectionAction(slug: string, collectionId: string) {
  const detail = await translateServiceError(async () =>
    detachServiceCollectionCommand(await authzFromSession(), slug, z.uuid().parse(collectionId)),
  );
  revalidateServices(slug);
  return detail;
}

export async function setServiceContentDefaultAction(slug: string, input: unknown) {
  const detail = await translateServiceError(async () =>
    setServiceContentDefaultCommand(
      await authzFromSession(),
      slug,
      ServiceSetContentDefaultSchema.parse(input),
    ),
  );
  revalidateServices(slug);
  return detail;
}

export async function attachServiceChannelAction(slug: string, input: unknown) {
  const detail = await translateServiceError(async () =>
    attachServiceChannelCommand(
      await authzFromSession(),
      slug,
      ServiceAttachChannelSchema.parse(input),
    ),
  );
  revalidateServices(slug);
  return detail;
}

export async function detachServiceChannelAction(slug: string, apiKeyId: string) {
  const detail = await translateServiceError(async () =>
    detachServiceChannelCommand(await authzFromSession(), slug, z.uuid().parse(apiKeyId)),
  );
  revalidateServices(slug);
  return detail;
}

export async function createServiceFromSetupAction(input: unknown) {
  const detail = await translateServiceError(async () =>
    createServiceFromSetupCommand(
      await authzFromSession(),
      ServiceCreateFromSetupSchema.parse(input),
    ),
  );
  revalidateServices(detail.slug);
  return detail;
}

export async function adoptServiceCandidateAction(input: unknown) {
  const detail = await translateServiceError(async () =>
    adoptServiceCandidateCommand(
      await authzFromSession(),
      ServiceAdoptCandidateSchema.parse(input),
    ),
  );
  revalidateServices(detail.slug);
  return detail;
}

/** The builder's first step — persists the draft the moment Purpose is valid. */
export async function createServiceDraftAction(input: unknown) {
  const detail = await translateServiceError(async () =>
    createServiceDraftCommand(await authzFromSession(), ServiceCreateDraftSchema.parse(input)),
  );
  revalidateServices(detail.slug);
  return detail;
}

export async function provisionServiceKnowledgeAction(slug: string, input: unknown) {
  const detail = await translateServiceError(async () =>
    provisionServiceKnowledgeCommand(
      await authzFromSession(),
      slug,
      ServiceProvisionKnowledgeSchema.parse(input),
    ),
  );
  revalidateServices(slug);
  return detail;
}

/**
 * Upload one classified document into a knowledge space owned by the service.
 * FormData transport (a `File` can't cross a JSON action boundary); multi-file
 * batches are a client-side loop calling this once per file.
 */
export async function uploadServiceDocumentAction(slug: string, formData: FormData) {
  const result = await translateServiceError(async () => {
    const file = formData.get("file");
    if (!(file instanceof File)) throw new Error("missing `file` form field");
    const collectionId = z.uuid().parse(formData.get("collectionId"));
    const tierRaw = formData.get("authorityTier");
    const authorityTier =
      typeof tierRaw === "string" && (AUTHORITY_TIERS as readonly string[]).includes(tierRaw)
        ? (tierRaw as AuthorityTier)
        : undefined;
    const sensitivityRaw = formData.get("sensitivity");
    const sensitivity =
      typeof sensitivityRaw === "string" &&
      (SENSITIVITY_LEVELS as readonly string[]).includes(sensitivityRaw)
        ? (sensitivityRaw as SensitivityLevel)
        : undefined;
    return uploadServiceDocumentCommand(await authzFromSession(), slug, collectionId, file, {
      authorityTier,
      sensitivity,
    });
  });
  revalidateServices(slug);
  return result;
}

export async function publishServiceChannelAction(slug: string, input: unknown) {
  const result = await translateServiceError(async () =>
    publishServiceChannelCommand(
      await authzFromSession(),
      slug,
      ServicePublishChannelSchema.parse(input),
    ),
  );
  revalidateServices(slug);
  return result;
}

export async function retryServiceChannelAction(slug: string, apiKeyId: string) {
  const detail = await translateServiceError(async () =>
    syncServiceChannelCommand(await authzFromSession(), slug, z.uuid().parse(apiKeyId)),
  );
  revalidateServices(slug);
  return detail;
}

/**
 * Re-read one channel's destination now. Bypasses the probe cache — this is the
 * operator asking, not a page render.
 */
export async function checkServiceChannelUpstreamAction(slug: string, apiKeyId: string) {
  const result = await translateServiceError(async () =>
    checkServiceChannelUpstreamCommand(await authzFromSession(), slug, z.uuid().parse(apiKeyId)),
  );
  revalidateServices(slug);
  return result;
}

/** Approve reach the sweep found beyond the recorded destination. */
export async function acknowledgeServiceChannelReachAction(
  slug: string,
  apiKeyId: string,
  refIds: string[],
) {
  const result = await translateServiceError(async () =>
    acknowledgeServiceChannelReachCommand(
      await authzFromSession(),
      slug,
      ServiceAcknowledgeChannelReachSchema.parse({ apiKeyId, refIds }),
    ),
  );
  revalidateServices(slug);
  return result;
}

export async function unpublishServiceChannelAction(slug: string, apiKeyId: string) {
  const detail = await translateServiceError(async () =>
    unpublishServiceChannelCommand(await authzFromSession(), slug, z.uuid().parse(apiKeyId)),
  );
  revalidateServices(slug);
  return detail;
}

/**
 * Rotate a channel's credential from the service. Returns the one-time bearer
 * cleartext for direct-MCP channels; managed channels re-provision instead
 * (the destination installs the new bearer) and return null.
 */
export async function rotateServiceChannelAction(slug: string, apiKeyId: string) {
  const result = await translateServiceError(async () =>
    rotateServiceChannelCommand(await authzFromSession(), slug, z.uuid().parse(apiKeyId)),
  );
  revalidateServices(slug);
  return result;
}

export async function confirmServiceMigrationAction(slug: string) {
  const row = await translateServiceError(async () =>
    confirmServiceMigrationCommand(await authzFromSession(), slug),
  );
  revalidateServices(slug);
  return row;
}

export async function saveServiceSetupStateAction(slug: string, input: unknown) {
  const detail = await translateServiceError(async () =>
    saveServiceSetupStateCommand(
      await authzFromSession(),
      slug,
      ServiceSaveSetupStateSchema.parse(input),
    ),
  );
  revalidateServices(slug);
  return detail;
}

/** The service's declared runtime policy plus what it resolves to right now. */
export async function getServiceRuntimePolicyAction(slug: string) {
  return translateServiceError(async () =>
    getServiceRuntimePolicyCommand(await authzFromSession(), slug),
  );
}

/**
 * Declare which models and retrieval settings this service's channels run on.
 * Takes effect on every live channel immediately — the UI warns before saving.
 */
export async function setServiceRuntimePolicyAction(slug: string, input: unknown) {
  const policy = await translateServiceError(async () =>
    setServiceRuntimePolicyCommand(
      await authzFromSession(),
      slug,
      ServiceRuntimePolicySchema.parse(input),
    ),
  );
  revalidateServices(slug);
  return policy;
}

/** Drop every override — back to deployment defaults on every axis. */
export async function clearServiceRuntimePolicyAction(slug: string) {
  const policy = await translateServiceError(async () =>
    clearServiceRuntimePolicyCommand(await authzFromSession(), slug),
  );
  revalidateServices(slug);
  return policy;
}

/** Import every safe legacy delivery as a migrated service. Idempotent. */
export async function migrateEligibleServicesAction() {
  const result = await translateServiceError(async () =>
    migrateEligibleServicesCommand(await authzFromSession()),
  );
  revalidateServices();
  return result;
}
