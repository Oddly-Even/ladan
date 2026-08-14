/**
 * MCP `prompts` primitive — thin adapter over the vendor-neutral recipe catalog
 * (`src/lib/recipes/**`). The catalog is the single source shared with the
 * OpenWebUI integration, so the same recipes surface whether the org consumes
 * Ladan through Eneo (native MCP prompts) or OpenWebUI (provisioned presets).
 *
 * Recipes are filtered to the server's effective tool kinds (the same list the
 * steering prompt is built from in `server.ts`), so capability/collection scoping
 * support comes for free, and a recipe never references a
 * tool the grant didn't expose. The stored recipe overlay + request locale are
 * threaded in by the caller (`server.ts`).
 */
import type { AppLocale } from "@/i18n/routing";
import { recipePromptDefs, type PromptDefinition } from "@/lib/recipes/mcp-projection";
import type { RecipeRow } from "@/lib/recipes/types";

export type { PromptDefinition };

/**
 * The prompt definitions a server should expose for the given effective tool
 * kinds. `locale` selects the recipe language (defaults to English, matching the
 * prior MCP-prompt behavior); `rows` is the stored recipe overlay merged over the
 * coded catalog (empty/null ⇒ catalog defaults).
 */
export function promptDefsForToolKinds(
  toolKinds: string[],
  locale: AppLocale = "en",
  rows: readonly RecipeRow[] | null = null,
): PromptDefinition[] {
  return recipePromptDefs(toolKinds, locale, rows);
}
