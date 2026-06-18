"use server";

import { authzFromSession, requireCan } from "@/lib/auth/authz";
import { SuggestSourceTypeSchema } from "@/lib/schemas/source-type-advisor";
import { suggestSourceTypeCommand } from "@/lib/commands/source-type-advisor";

/**
 * Read-only: rank which source type fits the operator's described material. No
 * revalidation — this mutates nothing (the advisor routes into the existing
 * create flows, which audit + revalidate on their own).
 */
export async function suggestSourceTypeAction(input: unknown) {
  await requireCan("read", "Collection");
  return suggestSourceTypeCommand(await authzFromSession(), SuggestSourceTypeSchema.parse(input));
}
