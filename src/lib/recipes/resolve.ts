/**
 * Pure resolution shared by both projectors: project the bilingual code defaults
 * to a locale, apply the operator override (wholesale replace — same all-or-nothing
 * semantic the OpenWebUI content merge used: `null` ⇒ defaults, `[]` ⇒ explicitly
 * none), and the ANY-OF tool-gate predicate.
 */
import type { AppLocale } from "@/i18n/routing";
import { RECIPE_DEFAULTS } from "./catalog";
import type { Recipe, StoredRecipe } from "./types";

/** Project one bilingual default to a single-language `StoredRecipe`. */
export function projectRecipe(r: Recipe, locale: AppLocale): StoredRecipe {
  return {
    id: r.id,
    command: r.command[locale],
    title: r.title[locale],
    body: r.body[locale],
    requiresTools: r.requiresTools,
  };
}

/** The default catalog projected to a locale. */
export function defaultStoredRecipes(locale: AppLocale): StoredRecipe[] {
  return RECIPE_DEFAULTS.map((r) => projectRecipe(r, locale));
}

/**
 * The effective recipe set: the operator override when present (any non-null
 * value, including an empty list = "no recipes"), otherwise the defaults
 * projected to `locale`.
 */
export function resolveStoredRecipes(
  locale: AppLocale,
  overrides: StoredRecipe[] | null | undefined,
): StoredRecipe[] {
  return overrides == null ? defaultStoredRecipes(locale) : overrides;
}

/** Whether a recipe's ANY-OF tool gate is satisfied by the available tool kinds. */
export function recipeAvailable(
  recipe: Pick<StoredRecipe, "requiresTools">,
  toolKinds: ReadonlySet<string>,
): boolean {
  return recipe.requiresTools.length === 0 || recipe.requiresTools.some((t) => toolKinds.has(t));
}

/**
 * Derive a stable recipe `id` (the MCP prompt name + reconciliation key) from its
 * slash-command, so operators only manage the command. Unicode letters/numbers are
 * kept (Swedish commands like `/lägesbild` → `lägesbild`); other runs collapse to `_`.
 */
export function idFromCommand(command: string): string {
  return command
    .trim()
    .replace(/^\/+/, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
}
