/**
 * Pure resolution shared by both projectors: project the bilingual code defaults
 * to a locale, MERGE the stored per-recipe overlay rows over them, and the
 * ANY-OF tool-gate predicate.
 *
 * The overlay replaced a wholesale array (`recipe_override`): a stored row whose
 * id matches a coded default overrides that default in place, a tombstone
 * suppresses it, and a row with an unknown id appends. So a coded default added
 * in a later release now reaches a deployment that customized its catalog —
 * which is the same mechanism that lets a bundle add a recipe to a customized
 * deployment.
 */
import type { AppLocale } from "@/i18n/routing";
import { RECIPE_DEFAULTS } from "./catalog";
import type { Recipe, RecipeRow, StoredRecipe } from "./types";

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

/** A stored content row narrowed to the resolved shape (tombstones never reach this). */
function rowToStored(r: RecipeRow): StoredRecipe {
  return {
    id: r.id,
    command: r.command ?? "",
    title: r.title ?? "",
    body: r.body ?? "",
    requiresTools: r.requiresTools,
  };
}

/**
 * The effective recipe set: coded defaults projected to `locale`, with the
 * stored overlay merged over them and the whole list stably sorted by position.
 *
 * A coded default keeps its catalog index as position unless a stored row gives
 * it one, so a recipe added upstream lands next to its siblings rather than at
 * the end.
 */
export function resolveStoredRecipes(
  locale: AppLocale,
  rows: readonly RecipeRow[] | null | undefined,
): StoredRecipe[] {
  const overlay = new Map((rows ?? []).map((r) => [r.id, r] as const));
  const merged: { recipe: StoredRecipe; position: number }[] = [];

  for (const [index, coded] of RECIPE_DEFAULTS.entries()) {
    const row = overlay.get(coded.id);
    overlay.delete(coded.id);
    if (row?.deletedAt) continue;
    if (row) merged.push({ recipe: rowToStored(row), position: row.position });
    else merged.push({ recipe: projectRecipe(coded, locale), position: index });
  }
  // Rows with no coded counterpart: operator- or bundle-authored recipes. An
  // orphan tombstone (a coded default that no longer exists) is simply ignored.
  for (const row of overlay.values()) {
    if (row.deletedAt) continue;
    merged.push({ recipe: rowToStored(row), position: row.position });
  }

  return merged
    .map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => a.position - b.position || a.index - b.index)
    .map((entry) => entry.recipe);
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
