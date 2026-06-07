/**
 * Persistence for the neutral recipe override (the `recipe_override` singleton).
 * Mirrors `openwebui/content.ts`: a best-effort read (an unmigrated DB or read
 * error resolves to "no override" ⇒ catalog defaults, so neither MCP server
 * builds nor OpenWebUI provisioning ever break on a content-read failure), and a
 * full-replace upsert.
 *
 * Adds a small module cache because the MCP projection reads the override on
 * every MCP server build (including stateless reconstitutes); the cache is
 * invalidated by the update command (`invalidateRecipeOverridesCache`).
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { recipeOverride } from "@/lib/db/schema";
import type { StoredRecipe } from "./types";

const SINGLETON_ID = "singleton";

/** `null` ⇒ no override stored (use catalog defaults); a list ⇒ wholesale replace. */
export type RecipeOverride = StoredRecipe[] | null;

let cache: { value: RecipeOverride } | null = null;

/** Drop the cached override — call after a write so the next read reflects it. */
export function invalidateRecipeOverridesCache(): void {
  cache = null;
}

/**
 * The stored override, or `null` when none is set. Best-effort + cached.
 * (Cache hit returns the same reference; callers must not mutate it.)
 */
export async function loadRecipeOverrides(): Promise<RecipeOverride> {
  if (cache) return cache.value;
  let value: RecipeOverride = null;
  try {
    const [row] = await db
      .select({ recipes: recipeOverride.recipes })
      .from(recipeOverride)
      .where(eq(recipeOverride.id, SINGLETON_ID))
      .limit(1);
    value = row?.recipes ?? null;
  } catch {
    value = null;
  }
  cache = { value };
  return value;
}

/** Upsert the singleton override (full replace). `null` resets to catalog defaults. */
export async function upsertRecipeOverrides(recipes: RecipeOverride): Promise<void> {
  await db
    .insert(recipeOverride)
    .values({ id: SINGLETON_ID, recipes, updatedAt: new Date() })
    .onConflictDoUpdate({ target: recipeOverride.id, set: { recipes, updatedAt: new Date() } });
  invalidateRecipeOverridesCache();
}
