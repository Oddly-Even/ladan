"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  CollectionCreateSchema,
  CollectionDomainsSchema,
  CollectionUpdateSchema,
} from "@/lib/schemas/collection";
import {
  createCollectionCommand,
  deleteCollectionCommand,
  listCollectionsCommand,
  setCollectionDomainsCommand,
  setCollectionTagsCommand,
  updateCollectionCommand,
} from "@/lib/commands/collections";
import { runBulk, type BulkResult } from "@/lib/commands/bulk";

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
  const res = await deleteCollectionCommand(await authzFromSession(), slug);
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
  const result = await runBulk(slugs, (slug) => deleteCollectionCommand(authz, slug));
  revalidatePath("/");
  revalidatePath("/collections");
  revalidatePath("/mcp-servers");
  return result;
}

export async function bulkTagCollectionsAction(
  slugs: string[],
  tag: { key: string; label: string },
): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("update", "Collection");
  const result = await runBulk(slugs, (slug) => setCollectionTagsCommand(authz, slug, [tag]));
  revalidatePath("/collections");
  return result;
}

/** Backfill / transfer / co-file a collection across operator domains (admin-only). */
export async function setCollectionDomainsAction(slug: string, input: unknown) {
  const res = await setCollectionDomainsCommand(
    await authzFromSession(),
    slug,
    CollectionDomainsSchema.parse(input),
  );
  revalidatePath("/");
  revalidatePath("/collections");
  revalidatePath(`/collections/${slug}`);
  return res;
}
