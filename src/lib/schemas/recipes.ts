import { z } from "zod";

/**
 * Operator-editable shape for the vendor-neutral recipe catalog (the `/prompts`
 * editor + the management op). The `id` is derived server-side from `command`
 * (operators don't manage it), so it's absent here. `*Shape` is reused by the
 * web action + the management registry entry, per the command-layer convention.
 */
export const RecipeInputShape = {
  command: z.string().min(1).max(120),
  title: z.string().min(1).max(200),
  /** Instruction template; `{{var}}` placeholders become MCP args / OpenWebUI vars. */
  body: z.string().min(1).max(8000),
  /** ANY-OF tool-kind gate ([] ⇒ always available). */
  requiresTools: z.array(z.string().min(1).max(60)).max(20),
};

export const RecipesShape = {
  /** Full-replace override set; `null` resets to the coded default catalog. */
  recipes: z.array(z.object(RecipeInputShape)).max(50).nullable(),
};

export const RecipesSchema = z.object(RecipesShape);
export type RecipesInput = z.infer<typeof RecipesSchema>;
export type RecipeInput = z.infer<z.ZodObject<typeof RecipeInputShape>>;
