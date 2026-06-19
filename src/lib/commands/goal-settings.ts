/**
 * Goal-funnel example commands — the shared controller for the /prompts web
 * actions and the management MCP ops. The examples are the starter chips shown in
 * the "Bygg från ändamål" wizard; editing them here changes what every operator
 * sees when creating a knowledge space from a goal.
 *
 * Admin-only, gated on the `McpServer` subject (the curated-content surface the
 * /prompts page owns, alongside the recipe catalog). Commands take already-
 * validated input; the adapters parse with `@/lib/schemas/goal-examples`. Per the
 * command-layer rule the command owns authz + audit; locale is passed in.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type { AppLocale } from "@/i18n/routing";
import type { GoalExamplesInput } from "@/lib/schemas/goal-examples";
import { loadGoalExampleOverride, upsertGoalExampleOverride } from "@/lib/goal-settings/store";
import { defaultGoalExamples, resolveGoalExamples } from "@/lib/goal-settings/defaults";
import { actorFields } from "./audit";

/**
 * Read the effective examples (override ?? coded defaults projected to `locale`)
 * and whether they're customized (so the editor shows custom-vs-default). Plain
 * read, no audit.
 */
export async function loadGoalExamplesCommand(authz: AuthzContext, locale: AppLocale) {
  authz.require("manage", "McpServer");
  const override = await loadGoalExampleOverride();
  return {
    effective: resolveGoalExamples(locale, override),
    customized: override != null,
    // The coded defaults projected to `locale` — the editor previews them in
    // "Ladans standard" mode while a separate custom set is being edited.
    defaults: defaultGoalExamples(locale),
  };
}

/** Upsert the example override (full replace; `null` resets to the coded defaults). */
export function updateGoalExamplesCommand(authz: AuthzContext, input: GoalExamplesInput) {
  authz.require("manage", "McpServer");
  const examples =
    input.goalExamples &&
    input.goalExamples.map((e) => ({
      label: e.label.trim(),
      value: e.value.trim(),
    }));
  return withAudit(
    {
      action: "admin.goal_example_setting.update",
      ...actorFields(authz),
      targetType: "goal_example_setting",
      targetId: "singleton",
      params: input,
    },
    () => upsertGoalExampleOverride(examples ?? null),
  );
}
