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
import { withAudit } from "@/lib/audit/audited";

export async function listCollectionsAction() {
  await requireSession();
  return listCollections();
}

export async function createCollectionAction(input: unknown) {
  await requireSession();
  const parsed = CollectionCreateSchema.parse(input);
  return withAudit(
    { action: "admin.collection.create", targetType: "collection", params: parsed },
    async () => {
      const created = await createCollection(parsed);
      revalidatePath("/");
      return created;
    },
  );
}

export async function updateCollectionAction(slug: string, input: unknown) {
  await requireSession();
  const parsed = CollectionUpdateSchema.parse(input);
  return withAudit(
    {
      action: "admin.collection.update",
      targetType: "collection",
      targetId: slug,
      params: parsed,
    },
    async () => {
      const updated = await updateCollection(slug, parsed);
      if (!updated) throw new Error(`collection ${slug} not found`);
      revalidatePath("/");
      revalidatePath(`/collections/${slug}`);
      return updated;
    },
  );
}

export async function deleteCollectionAction(slug: string) {
  await requireSession();
  return withAudit(
    {
      action: "admin.collection.delete",
      targetType: "collection",
      targetId: slug,
      params: { slug },
    },
    async () => {
      const id = await deleteCollectionBySlug(slug);
      revalidatePath("/");
      return { found: id !== null };
    },
  );
}
