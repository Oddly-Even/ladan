"use server";

import { revalidatePath } from "next/cache";
import { z } from "@/lib/openapi/zod";
import { authzFromSession } from "@/lib/auth/authz";
import {
  ServiceAdoptCandidateSchema,
  ServiceAttachChannelSchema,
  ServiceAttachCollectionSchema,
  ServiceCreateFromSetupSchema,
  ServiceCreateSchema,
  ServiceUpdateSchema,
} from "@/lib/schemas/service";
import {
  adoptServiceCandidateCommand,
  archiveServiceCommand,
  attachServiceChannelCommand,
  attachServiceCollectionCommand,
  createServiceCommand,
  createServiceFromSetupCommand,
  deleteServiceCommand,
  detachServiceChannelCommand,
  detachServiceCollectionCommand,
  unarchiveServiceCommand,
  updateServiceCommand,
} from "@/lib/commands/services";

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
  const updated = await updateServiceCommand(
    await authzFromSession(),
    slug,
    ServiceUpdateSchema.parse(input),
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
