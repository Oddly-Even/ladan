"use server";

import { revalidatePath } from "next/cache";
import { getLocale } from "next-intl/server";
import { authzFromSession } from "@/lib/auth/authz";
import type { AppLocale } from "@/i18n/routing";
import { RecipesSchema } from "@/lib/schemas/recipes";
import { loadRecipesCommand, updateRecipesCommand } from "@/lib/commands/recipes";

/**
 * Web adapter for the `/prompts` recipe editor. Reads the operator UI locale so
 * the effective defaults render in the operator's language; the command owns
 * authz + audit (per the command-layer convention).
 */
export async function loadRecipesAction() {
  const locale = (await getLocale()) as AppLocale;
  return loadRecipesCommand(await authzFromSession(), locale);
}

export async function updateRecipesAction(input: unknown) {
  const parsed = RecipesSchema.parse(input);
  await updateRecipesCommand(await authzFromSession(), parsed);
  revalidatePath("/prompts");
}
