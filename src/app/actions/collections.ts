"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth/session";
import { CollectionCreateWithMcpSchema, CollectionUpdateSchema } from "@/lib/schemas/collection";
import {
  createCollectionWithOptionalMcp,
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
  const parsed = CollectionCreateWithMcpSchema.parse(input);
  return withAudit(
    { action: "admin.collection.create", targetType: "collection", params: parsed },
    async () => {
      const created = await createCollectionWithOptionalMcp(parsed);
      revalidatePath("/");
      revalidatePath("/collections");
      revalidatePath("/mcp-servers");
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
      revalidatePath("/collections");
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
      revalidatePath("/collections");
      return { found: id !== null };
    },
  );
}
