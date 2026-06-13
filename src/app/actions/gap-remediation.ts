"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession, requireCan } from "@/lib/auth/authz";
import {
  ApplyGapRemediationSchema,
  SuggestGapRemediationSchema,
} from "@/lib/schemas/gap-remediation";
import {
  applyGapRemediationCommand,
  suggestGapRemediationCommand,
} from "@/lib/commands/gap-remediation";

/**
 * Read-only: turn one mined gap cluster into concrete, hydrated actions. No
 * revalidation — this mutates nothing.
 */
export async function suggestGapRemediationAction(input: unknown) {
  await requireCan("read", "Insights");
  return suggestGapRemediationCommand(
    await authzFromSession(),
    SuggestGapRemediationSchema.parse(input),
  );
}

/**
 * Apply the operator-selected actions (install sources / tune crawls / enable
 * rerank / create spaces) and mark the gap addressed. Each composed command
 * audits independently; revalidate every surface a created/changed source or
 * space shows up on, plus the insights board.
 */
export async function applyGapRemediationAction(input: unknown) {
  const result = await applyGapRemediationCommand(
    await authzFromSession(),
    ApplyGapRemediationSchema.parse(input),
  );
  revalidatePath("/insights");
  revalidatePath("/collections");
  revalidatePath("/sources");
  revalidatePath("/crawls");
  return result;
}
