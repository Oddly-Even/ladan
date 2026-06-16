"use server";

import { revalidatePath } from "next/cache";
import { getLocale } from "next-intl/server";
import { authzFromSession } from "@/lib/auth/authz";
import type { AppLocale } from "@/i18n/routing";
import { GoalExamplesSchema } from "@/lib/schemas/goal-examples";
import { loadGoalExamplesCommand, updateGoalExamplesCommand } from "@/lib/commands/goal-settings";

/**
 * Web adapter for the goal-funnel example editor on `/settings`. Reads the
 * operator UI locale so the effective defaults render in the operator's language;
 * the command owns authz + audit (per the command-layer convention).
 */
export async function loadGoalExamplesAction() {
  const locale = (await getLocale()) as AppLocale;
  return loadGoalExamplesCommand(await authzFromSession(), locale);
}

export async function updateGoalExamplesAction(input: unknown) {
  const parsed = GoalExamplesSchema.parse(input);
  await updateGoalExamplesCommand(await authzFromSession(), parsed);
  // The editor lives on /settings; the goal funnel reads the override in the app
  // layout, so refresh that too for the chips to update without a hard reload.
  revalidatePath("/settings");
  revalidatePath("/", "layout");
}
