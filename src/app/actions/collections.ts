"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import { CollectionCreateWithMcpSchema, CollectionUpdateSchema } from "@/lib/schemas/collection";
import {
  createCollectionCommand,
  deleteCollectionCommand,
  listCollectionsCommand,
  updateCollectionCommand,
} from "@/lib/commands/collections";

export async function listCollectionsAction() {
  return listCollectionsCommand(await authzFromSession());
}

export async function createCollectionAction(input: unknown) {
  const created = await createCollectionCommand(
    await authzFromSession(),
    CollectionCreateWithMcpSchema.parse(input),
  );
  revalidatePath("/");
  revalidatePath("/collections");
  revalidatePath("/mcp-servers");
  return created;
}

export async function updateCollectionAction(slug: string, input: unknown) {
  const updated = await updateCollectionCommand(
    await authzFromSession(),
    slug,
    CollectionUpdateSchema.parse(input),
  );
  revalidatePath("/");
  revalidatePath("/collections");
  revalidatePath(`/collections/${slug}`);
  return updated;
}

export async function deleteCollectionAction(slug: string) {
  const res = await deleteCollectionCommand(await authzFromSession(), slug);
  revalidatePath("/");
  revalidatePath("/collections");
  return res;
}
