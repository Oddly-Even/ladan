/**
 * Recipe-catalog commands — the shared controller for the `/prompts` web actions
 * and the management MCP ops. The recipe catalog is the vendor-neutral source
 * projected to BOTH integrations (Eneo MCP prompts + OpenWebUI presets), so
 * editing it here changes what every integration exposes.
 *
 * Admin-only, gated on the `Recipe` subject. It used to borrow `McpServer`,
 * which stopped meaning the right thing once configured endpoints became
 * demoted infrastructure — the recipe catalog is deployment-wide prompt text,
 * not an endpoint concern. Commands take already-validated input; the adapters
 * parse with `@/lib/schemas/recipes`. Per the command-layer rule, the command
 * owns authz + audit; locale is passed in (never read from ambient here).
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type { AppLocale } from "@/i18n/routing";
import type { RecipesInput } from "@/lib/schemas/recipes";
import { loadRecipeRows, replaceRecipeCatalog } from "@/lib/recipes/store";
import { idFromCommand, resolveStoredRecipes } from "@/lib/recipes/resolve";
import { RECIPE_GATE_TOOL_KINDS } from "@/lib/recipes/catalog";
import type { StoredRecipe } from "@/lib/recipes/types";
import { actorFields } from "./audit";

/**
 * Read the effective recipes (the coded defaults with the stored overlay merged
 * over them, projected to `locale`), whether the catalog is customized, and the
 * tool kinds a recipe may gate on. Plain read, no audit.
 *
 * `overrides` is `null` on a pristine deployment and otherwise the effective
 * list — which is exactly the full-replace payload `updateRecipesCommand`
 * expects, so a get → update round-trip preserves the current state. (The
 * overlay's raw rows are NOT that payload: a customized deployment can still
 * inherit untouched coded defaults, and echoing only the rows would silently
 * drop them.)
 */
export async function loadRecipesCommand(authz: AuthzContext, locale: AppLocale) {
  authz.require("manage", "Recipe");
  const rows = await loadRecipeRows();
  const effective = resolveStoredRecipes(locale, rows);
  return {
    effective,
    overrides: rows.length > 0 ? effective : null,
    gateToolKinds: [...RECIPE_GATE_TOOL_KINDS],
  };
}

/**
 * Replace the recipe catalog (full replace; `null` resets to the coded catalog).
 * Each recipe's stable `id` is derived from its command; duplicate ids are
 * rejected so the MCP prompt names + OpenWebUI commands stay unique. Coded
 * defaults missing from the list are tombstoned, not merely absent.
 */
export function updateRecipesCommand(authz: AuthzContext, input: RecipesInput) {
  authz.require("manage", "Recipe");
  const recipes: StoredRecipe[] | null = input.recipes && toStoredRecipes(input.recipes);
  return withAudit(
    {
      action: "admin.recipes.update",
      ...actorFields(authz),
      targetType: "recipe",
      targetId: "catalog",
      params: input,
    },
    () => replaceRecipeCatalog(recipes),
  );
}

function toStoredRecipes(recipes: RecipesInput["recipes"] & object): StoredRecipe[] {
  const seen = new Set<string>();
  return recipes.map((r) => {
    const id = idFromCommand(r.command);
    if (!id) throw new Error(`recipe command "${r.command}" yields an empty id`);
    if (seen.has(id)) throw new Error(`duplicate recipe id "${id}" (from command "${r.command}")`);
    seen.add(id);
    return {
      id,
      command: r.command.trim(),
      title: r.title.trim(),
      body: r.body.trim(),
      requiresTools: r.requiresTools,
    };
  });
}
