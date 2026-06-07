/**
 * OpenWebUI projection of the neutral recipe catalog → `PromptRecipe[]`
 * slash-command presets. Same resolution + ANY-OF tool-gate as the MCP
 * projection, so OpenWebUI surfaces the same recipes as Eneo; the body keeps its
 * literal `{{var}}` placeholders for OpenWebUI's own prompt-variable UI to fill.
 *
 * Gating uses the tool kinds the pairing's callback API key actually exposes, so
 * an instance never gets a `/eservices` preset when no e-service collection is
 * reachable — matching the per-grant gating MCP clients already get.
 */
import type { AppLocale } from "@/i18n/routing";
import { recipeAvailable, resolveStoredRecipes } from "@/lib/recipes/resolve";
import type { StoredRecipe } from "@/lib/recipes/types";
import type { PromptRecipe } from "./defaults";

export function recipesForOpenWebUi(
  locale: AppLocale,
  overrides: StoredRecipe[] | null | undefined,
  availableToolKinds: ReadonlySet<string>,
): PromptRecipe[] {
  return resolveStoredRecipes(locale, overrides)
    .filter((r) => recipeAvailable(r, availableToolKinds))
    .map((r) => ({ command: r.command, title: r.title, content: r.body }));
}
