import { z } from "zod";

/**
 * Operator-editable shape for the goal-funnel starter examples (the /prompts
 * editor + the management op). `label` is the chip text; `value` is the goal
 * sentence prefilled when the chip is clicked. `*Shape` is reused by the web
 * action + the management registry entry, per the command-layer convention.
 */
export const GoalExampleInputShape = {
  label: z.string().min(1).max(80),
  value: z.string().min(1).max(2000),
};

export const GoalExamplesShape = {
  /** Full-replace override set; `null` resets to the coded defaults. */
  goalExamples: z.array(z.object(GoalExampleInputShape)).max(24).nullable(),
};

export const GoalExamplesSchema = z.object(GoalExamplesShape);
export type GoalExamplesInput = z.infer<typeof GoalExamplesSchema>;
