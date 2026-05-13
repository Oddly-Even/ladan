"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth/session";
import { CollectionCreateSchema, CollectionUpdateSchema } from "@/lib/schemas/collection";
import {
  createCollection,
  deleteCollectionBySlug,
  listCollections,
  updateCollection,
} from "@/lib/providers/collections";

export async function listCollectionsAction() {
  await requireSession();
  return listCollections();
}

export async function createCollectionAction(input: unknown) {
  await requireSession();
  const parsed = CollectionCreateSchema.parse(input);
  const created = await createCollection(parsed);
  revalidatePath("/");
  return created;
}

export async function updateCollectionAction(slug: string, input: unknown) {
  await requireSession();
  const parsed = CollectionUpdateSchema.parse(input);
  const updated = await updateCollection(slug, parsed);
  if (!updated) throw new Error(`collection ${slug} not found`);
  revalidatePath("/");
  revalidatePath(`/collections/${slug}`);
  return updated;
}

export async function deleteCollectionAction(slug: string) {
  await requireSession();
  const id = await deleteCollectionBySlug(slug);
  revalidatePath("/");
  return { found: id !== null };
}
