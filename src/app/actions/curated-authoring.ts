"use server";

import { requireCan, authzFromSession } from "@/lib/auth/authz";
import { SuggestCuratedDocSchema } from "@/lib/schemas/curated-authoring";
import { suggestCuratedDocCommand } from "@/lib/commands/curated-authoring";

/**
 * Read-only: ask the helper model to draft a curated document from a brief,
 * following the chosen template. No revalidation — this mutates nothing (the
 * operator saves the draft through `upsertCuratedDocAction`). Mirrors
 * `suggestSpaceSetupAction`.
 */
export async function suggestCuratedDocAction(input: unknown) {
  await requireCan("read", "Source");
  return suggestCuratedDocCommand(await authzFromSession(), SuggestCuratedDocSchema.parse(input));
}
