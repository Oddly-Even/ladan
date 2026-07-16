"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "@/lib/openapi/zod";
import { authzFromSession } from "@/lib/auth/authz";
import {
  ServiceAdoptCandidateSchema,
  ServiceAttachChannelSchema,
  ServiceAttachCollectionSchema,
  ServiceCreateDraftSchema,
  ServiceCreateFromSetupSchema,
  ServiceCreateSchema,
  ServiceProvisionKnowledgeSchema,
  ServicePublishChannelSchema,
  ServiceSaveSetupStateSchema,
  ServiceUpdateSchema,
} from "@/lib/schemas/service";
import { AUTHORITY_TIERS, type AuthorityTier } from "@/lib/authority/tiers";
import { SENSITIVITY_LEVELS, type SensitivityLevel } from "@/lib/confidentiality/levels";
import {
  adoptServiceCandidateCommand,
  archiveServiceCommand,
  attachServiceChannelCommand,
  attachServiceCollectionCommand,
  confirmServiceMigrationCommand,
  createServiceCommand,
  createServiceDraftCommand,
  createServiceFromSetupCommand,
  deleteServiceCommand,
  detachServiceChannelCommand,
  detachServiceCollectionCommand,
  migrateEligibleServicesCommand,
  provisionServiceKnowledgeCommand,
  publishServiceChannelCommand,
  syncServiceChannelCommand,
  saveServiceSetupStateCommand,
  unarchiveServiceCommand,
  unpublishServiceChannelCommand,
  updateServiceCommand,
  uploadServiceDocumentCommand,
} from "@/lib/commands/services";
import { ServiceCommandError } from "@/lib/services/errors";

async function translateServiceError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof ServiceCommandError)) throw error;
    const t = await getTranslations("Errors.services");
    const keys = {
      NO_KNOWLEDGE: "noKnowledge",
      NO_DOCUMENTS: "noDocuments",
      NO_USABLE_DOCUMENTS: "noUsableDocuments",
      ACCESS_ACK_REQUIRED: "accessAckRequired",
      ASSISTANT_REQUIRED: "assistantRequired",
      MIGRATION_PURPOSE_REQUIRED: "migrationPurposeRequired",
      MIGRATION_AUDIENCE_REQUIRED: "migrationAudienceRequired",
      MIGRATION_DESTINATION_REQUIRED: "migrationDestinationRequired",
      MIGRATION_ACCESS_ACK_REQUIRED: "migrationAccessAckRequired",
      MIGRATION_AMBIGUOUS_DELIVERY: "migrationAmbiguousDelivery",
    } as const;
    throw new Error(t(keys[error.code], error.metadata));
  }
}

function revalidateServices(slug?: string) {
  revalidatePath("/");
  revalidatePath("/services");
  if (slug) revalidatePath(`/services/${slug}`);
}

export async function createServiceAction(input: unknown) {
  const created = await createServiceCommand(
    await authzFromSession(),
    ServiceCreateSchema.parse(input),
  );
  revalidateServices(created.slug);
  return created;
}

export async function updateServiceAction(slug: string, input: unknown) {
  const updated = await translateServiceError(async () =>
    updateServiceCommand(await authzFromSession(), slug, ServiceUpdateSchema.parse(input)),
  );
  revalidateServices(slug);
  return updated;
}

export async function archiveServiceAction(slug: string) {
  const archived = await archiveServiceCommand(await authzFromSession(), slug);
  revalidateServices(slug);
  return archived;
}

export async function unarchiveServiceAction(slug: string) {
  const unarchived = await unarchiveServiceCommand(await authzFromSession(), slug);
  revalidateServices(slug);
  return unarchived;
}

export async function deleteServiceAction(slug: string) {
  const result = await deleteServiceCommand(await authzFromSession(), slug);
  revalidateServices(slug);
  return result;
}

export async function attachServiceCollectionAction(slug: string, input: unknown) {
  const detail = await attachServiceCollectionCommand(
    await authzFromSession(),
    slug,
    ServiceAttachCollectionSchema.parse(input),
  );
  revalidateServices(slug);
  return detail;
}

export async function detachServiceCollectionAction(slug: string, collectionId: string) {
  const detail = await detachServiceCollectionCommand(
    await authzFromSession(),
    slug,
    z.uuid().parse(collectionId),
  );
  revalidateServices(slug);
  return detail;
}

export async function attachServiceChannelAction(slug: string, input: unknown) {
  const detail = await attachServiceChannelCommand(
    await authzFromSession(),
    slug,
    ServiceAttachChannelSchema.parse(input),
  );
  revalidateServices(slug);
  return detail;
}

export async function detachServiceChannelAction(slug: string, apiKeyId: string) {
  const detail = await detachServiceChannelCommand(
    await authzFromSession(),
    slug,
    z.uuid().parse(apiKeyId),
  );
  revalidateServices(slug);
  return detail;
}

export async function createServiceFromSetupAction(input: unknown) {
  const detail = await createServiceFromSetupCommand(
    await authzFromSession(),
    ServiceCreateFromSetupSchema.parse(input),
  );
  revalidateServices(detail.slug);
  return detail;
}

export async function adoptServiceCandidateAction(input: unknown) {
  const detail = await adoptServiceCandidateCommand(
    await authzFromSession(),
    ServiceAdoptCandidateSchema.parse(input),
  );
  revalidateServices(detail.slug);
  return detail;
}

/** The builder's first step — persists the draft the moment Purpose is valid. */
export async function createServiceDraftAction(input: unknown) {
  const detail = await createServiceDraftCommand(
    await authzFromSession(),
    ServiceCreateDraftSchema.parse(input),
  );
  revalidateServices(detail.slug);
  return detail;
}

export async function provisionServiceKnowledgeAction(slug: string, input: unknown) {
  const detail = await provisionServiceKnowledgeCommand(
    await authzFromSession(),
    slug,
    ServiceProvisionKnowledgeSchema.parse(input),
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
  const file = formData.get("file");
  if (!(file instanceof File)) {
    throw new Error("missing `file` form field");
  }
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
  const result = await uploadServiceDocumentCommand(
    await authzFromSession(),
    slug,
    collectionId,
    file,
    { authorityTier, sensitivity },
  );
  revalidateServices(slug);
  return result;
}

export async function publishServiceChannelAction(slug: string, input: unknown) {
  const detail = await translateServiceError(async () =>
    publishServiceChannelCommand(
      await authzFromSession(),
      slug,
      ServicePublishChannelSchema.parse(input),
    ),
  );
  revalidateServices(slug);
  return detail;
}

export async function retryServiceChannelAction(slug: string, apiKeyId: string) {
  const detail = await syncServiceChannelCommand(
    await authzFromSession(),
    slug,
    z.uuid().parse(apiKeyId),
  );
  revalidateServices(slug);
  return detail;
}

export async function unpublishServiceChannelAction(slug: string, apiKeyId: string) {
  const detail = await unpublishServiceChannelCommand(
    await authzFromSession(),
    slug,
    z.uuid().parse(apiKeyId),
  );
  revalidateServices(slug);
  return detail;
}

export async function confirmServiceMigrationAction(slug: string) {
  const row = await translateServiceError(async () =>
    confirmServiceMigrationCommand(await authzFromSession(), slug),
  );
  revalidateServices(slug);
  return row;
}

export async function saveServiceSetupStateAction(slug: string, input: unknown) {
  const detail = await saveServiceSetupStateCommand(
    await authzFromSession(),
    slug,
    ServiceSaveSetupStateSchema.parse(input),
  );
  revalidateServices(slug);
  return detail;
}

/** Import every safe legacy delivery as a migrated service. Idempotent. */
export async function migrateEligibleServicesAction() {
  const result = await migrateEligibleServicesCommand(await authzFromSession());
  revalidateServices();
  return result;
}
