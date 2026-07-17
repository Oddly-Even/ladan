"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import { CollectionCreateSchema, CollectionUpdateSchema } from "@/lib/schemas/collection";
import {
  createCollectionCommand,
  deleteCollectionCommand,
  listCollectionsCommand,
  setCollectionContentTagsCommand,
  setCollectionTagsCommand,
  updateCollectionCommand,
} from "@/lib/commands/collections";
import { runBulk, type BulkResult } from "@/lib/commands/bulk";
import { withServiceErrorTranslation } from "@/lib/services/error-i18n";

export async function listCollectionsAction() {
  return listCollectionsCommand(await authzFromSession());
}

export async function createCollectionAction(input: unknown) {
  const created = await createCollectionCommand(
    await authzFromSession(),
    CollectionCreateSchema.parse(input),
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
  const res = await withServiceErrorTranslation(async () =>
    deleteCollectionCommand(await authzFromSession(), slug),
  );
  revalidatePath("/");
  revalidatePath("/collections");
  return res;
}

/* Bulk actions — fan out over the single-item commands via `runBulk`, so each
   collection keeps its own RBAC check + audit row. Collections are keyed by
   slug. */

export async function bulkDeleteCollectionsAction(slugs: string[]): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("delete", "Collection");
  const result = await runBulk(slugs, (slug) =>
    withServiceErrorTranslation(() => deleteCollectionCommand(authz, slug)),
  );
  revalidatePath("/");
  revalidatePath("/collections");
  revalidatePath("/mcp-servers");
  return result;
}

/** Replace one collection's content tags (the per-resource "Add tags" editor). */
export async function setCollectionContentTagsAction(
  slug: string,
  tags: { key: string; label: string }[],
): Promise<{ tagged: number }> {
  const result = await setCollectionContentTagsCommand(await authzFromSession(), slug, tags);
  revalidatePath(`/collections/${slug}`);
  revalidatePath("/collections");
  revalidatePath("/tags");
  return result;
}

export async function bulkTagCollectionsAction(
  slugs: string[],
  tag: { key: string; label: string },
  scope: "content" | "domain" = "content",
): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("update", "Collection");
  const result = await runBulk(slugs, (slug) =>
    setCollectionTagsCommand(authz, slug, [tag], scope),
  );
  revalidatePath("/collections");
  revalidatePath("/tags");
  return result;
}
