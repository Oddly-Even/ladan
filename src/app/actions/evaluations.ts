"use server";

import { revalidatePath } from "next/cache";
import { withServiceErrorTranslation as translateServiceError } from "@/lib/services/error-i18n";
import { getLocale } from "next-intl/server";
import { authzFromSession } from "@/lib/auth/authz";
import {
  cancelEvalRunCommand,
  promoteEvalArmCommand,
  CancelRunSchema,
  createEvalSetCommand,
  CreateEvalSetSchema,
  deleteEvalSetCommand,
  deleteQuestionCommand,
  DeleteQuestionSchema,
  ExpectedToolOptionsSchema,
  getGrantSteeringPromptCommand,
  GrantSteeringPromptSchema,
  latestEvalRunCommand,
  listEvalArmOptionsCommand,
  listEvalExpectedToolOptionsCommand,
  listEvalRecipeOptionsCommand,
  previewEvalSearchCommand,
  PreviewSearchSchema,
  startEvalRunCommand,
  StartRunSchema,
  updateEvalSetCommand,
  UpdateEvalSetSchema,
  upsertQuestionCommand,
  UpsertQuestionSchema,
} from "@/lib/commands/evaluations";
import type { PreviewHit } from "@/lib/eval/types";

export async function createEvalSetAction(input: unknown) {
  const created = await createEvalSetCommand(
    await authzFromSession(),
    CreateEvalSetSchema.parse(input),
  );
  revalidatePath("/evaluations");
  return created;
}

export async function updateEvalSetAction(setId: string, input: unknown) {
  const updated = await updateEvalSetCommand(
    await authzFromSession(),
    setId,
    UpdateEvalSetSchema.parse(input),
  );
  revalidatePath("/evaluations");
  revalidatePath(`/evaluations/${setId}`);
  return updated;
}

export async function deleteEvalSetAction(setId: string) {
  const result = await deleteEvalSetCommand(await authzFromSession(), setId);
  revalidatePath("/evaluations");
  return result;
}

export async function upsertQuestionAction(input: unknown) {
  const parsed = UpsertQuestionSchema.parse(input);
  const result = await upsertQuestionCommand(await authzFromSession(), parsed);
  revalidatePath(`/evaluations/${parsed.evalSetId}`);
  return result;
}

export async function deleteQuestionAction(input: { id: string; evalSetId: string }) {
  const parsed = DeleteQuestionSchema.parse(input);
  const result = await deleteQuestionCommand(await authzFromSession(), parsed);
  revalidatePath(`/evaluations/${parsed.evalSetId}`);
  return result;
}

/**
 * Run a search against the set's collection so the question editor can show
 * hits to pick from. Read-only preview — no audit; the embedding cost is
 * recorded by `searchKnowledge` itself (phase `search-embed`).
 */
export async function previewEvalSearchAction(input: unknown): Promise<PreviewHit[]> {
  return previewEvalSearchCommand(await authzFromSession(), PreviewSearchSchema.parse(input));
}

/** Poll target for the live-run banner — the latest run's progress, or null. */
export async function latestEvalRunAction(setId: string) {
  return latestEvalRunCommand(await authzFromSession(), setId);
}

/** Grants + endpoints + the eval tools each exposes — populates the arm builder. */
export async function listEvalArmOptionsAction() {
  return listEvalArmOptionsCommand(await authzFromSession());
}

/**
 * The grant's generated steering prompt for an assistant arm — prefills the
 * "custom variant" textarea in the launch dialog with the real baseline.
 */
export async function getGrantSteeringPromptAction(input: unknown) {
  return getGrantSteeringPromptCommand(
    await authzFromSession(),
    GrantSteeringPromptSchema.parse(input),
  );
}

/** The resolved recipe catalog — populates the question editor's recipe picker. */
export async function listEvalRecipeOptionsAction() {
  return listEvalRecipeOptionsCommand(await authzFromSession());
}

/**
 * Routable tool kinds with operator-facing labels for the expected-tools
 * picker, scoped to the set's origin grant (null ⇒ full catalog).
 */
export async function listEvalExpectedToolOptionsAction(grantId: string | null) {
  const locale = (await getLocale()) as "sv" | "en";
  return listEvalExpectedToolOptionsCommand(
    await authzFromSession(),
    ExpectedToolOptionsSchema.parse({ grantId, locale }),
  );
}

export async function startEvalRunAction(input: unknown) {
  const parsed = StartRunSchema.parse(input);
  const run = await startEvalRunCommand(await authzFromSession(), parsed);
  revalidatePath(`/evaluations/${parsed.evalSetId}`);
  return run;
}

export async function cancelEvalRunAction(input: { runId: string; setId: string }) {
  const parsed = CancelRunSchema.parse(input);
  const result = await cancelEvalRunCommand(await authzFromSession(), parsed);
  revalidatePath(`/evaluations/${parsed.setId}`);
  return result;
}

/**
 * Write a run's winning arm into its service's live runtime policy — so a
 * measured win becomes the served configuration without anyone re-typing a
 * model id. Translated because the refusals (standalone grant, a pinned model
 * that fails clearance) are operator-facing.
 */
export async function promoteEvalArmAction(input: { runId: string; arm: "a" | "b" }) {
  const result = await translateServiceError(async () =>
    promoteEvalArmCommand(await authzFromSession(), input),
  );
  revalidatePath(`/services/${result.serviceSlug}`);
  return result;
}
