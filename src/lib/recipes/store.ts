/**
 * Persistence for the recipe overlay (the `recipe` table — one row per recipe,
 * merged over the coded catalog by `resolveStoredRecipes`). Mirrors
 * `openwebui/content.ts`: a best-effort read (an unmigrated DB or read error
 * resolves to "no rows" ⇒ catalog defaults, so neither MCP server builds nor
 * OpenWebUI provisioning ever break on a content-read failure), plus a
 * whole-catalog replace for the `/prompts` editor, which submits the full list.
 *
 * Adds a small module cache because the MCP projection reads the overlay on
 * every MCP server build (including stateless reconstitutes); the cache is
 * invalidated by the update command (`invalidateRecipeCache`).
 */
import { asc } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { recipe } from "@/lib/db/schema";
import { RECIPE_DEFAULTS } from "./catalog";
import type { RecipeRow, StoredRecipe } from "./types";

let cache: { value: RecipeRow[] } | null = null;

/** Drop the cached overlay — call after a write so the next read reflects it. */
export function invalidateRecipeCache(): void {
  cache = null;
}

/**
 * The stored overlay rows, empty when the catalog is untouched. Best-effort +
 * cached. (Cache hit returns the same reference; callers must not mutate it.)
 */
export async function loadRecipeRows(): Promise<RecipeRow[]> {
  if (cache) return cache.value;
  let value: RecipeRow[] = [];
  try {
    value = await db
      .select({
        id: recipe.id,
        position: recipe.position,
        command: recipe.command,
        title: recipe.title,
        body: recipe.body,
        requiresTools: recipe.requiresTools,
        deletedAt: recipe.deletedAt,
      })
      .from(recipe)
      .orderBy(asc(recipe.position), asc(recipe.id));
  } catch {
    value = [];
  }
  cache = { value };
  return value;
}

/**
 * Replace the whole catalog with `list` — the `/prompts` editor's save, which
 * always submits the complete effective list (it has no reorder control, only
 * add/remove), so every surviving recipe gets an explicit position and any coded
 * default the operator dropped becomes a tombstone.
 *
 * `null` resets to the coded defaults by clearing the overlay entirely.
 */
export async function replaceRecipeCatalog(list: StoredRecipe[] | null): Promise<void> {
  await db.transaction(async (tx) => {
    // A bundle-owned recipe stays bundle-owned through an editor save. The
    // operator edited its CONTENT; the update engine then reads that as
    // divergence and offers adopt-or-keep. Rewriting provenance here would
    // silently orphan the resource instead.
    const owned = new Map(
      (
        await tx
          .select({ id: recipe.id, source: recipe.source, bundleId: recipe.bundleId })
          .from(recipe)
      )
        .filter((r) => r.source === "bundle")
        .map((r) => [r.id, r.bundleId] as const),
    );
    await tx.delete(recipe);
    if (!list) return;

    const now = new Date();
    const kept = new Set(list.map((r) => r.id));
    const rows = list.map((r, position) => ({
      id: r.id,
      position,
      command: r.command,
      title: r.title,
      body: r.body,
      requiresTools: r.requiresTools,
      deletedAt: null,
      source: owned.has(r.id) ? ("bundle" as const) : ("operator" as const),
      bundleId: owned.get(r.id) ?? null,
      updatedAt: now,
    }));
    // Tombstone every coded default the operator dropped, so a release that
    // still ships the default doesn't resurrect it. Position is the coded index
    // and is inert for a tombstone — it only matters if the row is later revived.
    const tombstones = RECIPE_DEFAULTS.flatMap((coded, position) =>
      kept.has(coded.id)
        ? []
        : [
            {
              id: coded.id,
              position,
              command: null,
              title: null,
              body: null,
              requiresTools: [],
              deletedAt: now,
              source: owned.has(coded.id) ? ("bundle" as const) : ("operator" as const),
              bundleId: owned.get(coded.id) ?? null,
              updatedAt: now,
            },
          ],
    );

    const all = [...rows, ...tombstones];
    if (all.length > 0) await tx.insert(recipe).values(all);
  });
  invalidateRecipeCache();
}
