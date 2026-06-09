"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import { ImportCrawlSourcesSchema } from "@/lib/schemas/import-source";
import { importCrawlSourcesCommand } from "@/lib/commands/imports";

/**
 * Bulk-import crawl sources from a parsed URL set. `collectionSlug` is optional:
 * null stages the sources unlinked in the registry (the operator links them to
 * knowledge spaces later). The UI parses the CSV client-side; the schema
 * re-validates here before the command creates the sources. Returns the per-row
 * outcome summary for the dialog.
 */
export async function importCrawlSourcesAction(collectionSlug: string | null, input: unknown) {
  const result = await importCrawlSourcesCommand(
    await authzFromSession(),
    collectionSlug,
    ImportCrawlSourcesSchema.parse(input),
  );
  if (collectionSlug) revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/crawls");
  revalidatePath("/sources");
  return result;
}
