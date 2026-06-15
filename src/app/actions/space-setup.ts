"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { authzFromSession, requireCan } from "@/lib/auth/authz";
import { SuggestSpaceSetupSchema, ApplySpaceSetupSchema } from "@/lib/schemas/space-setup";
import {
  suggestSpaceSetupCommand,
  applySpaceSetupCommand,
  setupSourcesStatusCommand,
} from "@/lib/commands/space-setup";

const SetupSourcesStatusSchema = z.array(
  z.object({
    sourceId: z.string().uuid(),
    kind: z.enum(["entry", "dataset", "dataportal", "eservice"]),
    title: z.string(),
  }),
);

/**
 * Read-only: ask the helper model for a space-setup proposal. No revalidation —
 * this mutates nothing.
 */
export async function suggestSpaceSetupAction(input: unknown) {
  await requireCan("read", "Collection");
  return suggestSpaceSetupCommand(await authzFromSession(), SuggestSpaceSetupSchema.parse(input));
}

/**
 * One-click apply: create the proposed space and install the chosen sources.
 * Mirrors `installCatalogSourceAction`'s revalidation surface plus the new
 * collection's detail page.
 */
export async function applySpaceSetupAction(input: unknown) {
  const result = await applySpaceSetupCommand(
    await authzFromSession(),
    ApplySpaceSetupSchema.parse(input),
  );
  revalidatePath("/collections");
  revalidatePath("/open-data");
  revalidatePath("/sources");
  revalidatePath("/crawls");
  revalidatePath(`/collections/${result.slug}`);
  return result;
}

/**
 * Read-only: live indexing status for sources a just-applied package installed.
 * Polled by the wizard's post-apply panel. No revalidation — mutates nothing.
 */
export async function setupSourcesStatusAction(input: unknown) {
  return setupSourcesStatusCommand(await authzFromSession(), SetupSourcesStatusSchema.parse(input));
}
