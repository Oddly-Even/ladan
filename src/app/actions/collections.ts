"use server";

import { revalidatePath } from "next/cache";
import { requireCan } from "@/lib/auth/authz";
import { CollectionCreateWithMcpSchema, CollectionUpdateSchema } from "@/lib/schemas/collection";
import {
  createCollectionWithOptionalMcp,
  deleteCollectionBySlug,
  listCollections,
  updateCollection,
} from "@/lib/providers/collections";
import { withAudit } from "@/lib/audit/audited";

export async function listCollectionsAction() {
  await requireCan("read", "Collection");
  return listCollections();
}

export async function createCollectionAction(input: unknown) {
  await requireCan("create", "Collection");
  const parsed = CollectionCreateWithMcpSchema.parse(input);
  return withAudit(
    {
      action: "admin.collection.create",
      targetType: "collection",
      resolveTargetId: (c) => c.collection.id,
      params: parsed,
    },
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
  await requireCan("update", "Collection");
  const parsed = CollectionUpdateSchema.parse(input);
  return withAudit(
    {
      action: "admin.collection.update",
      targetType: "collection",
      resolveTargetId: (c) => c.id,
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
  await requireCan("delete", "Collection");
  return withAudit(
    {
      action: "admin.collection.delete",
      targetType: "collection",
      resolveTargetId: (r) => r.id,
      params: { slug },
    },
    async () => {
      const id = await deleteCollectionBySlug(slug);
      revalidatePath("/");
      revalidatePath("/collections");
      return { found: id !== null, id };
    },
  );
}
