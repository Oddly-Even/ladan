/**
 * The `recipe` overlay table — store round-trip and, crucially, **migration
 * equivalence**: the effective list an existing deployment gets from the overlay
 * must be byte-identical to what the retired `recipe_override` array produced.
 *
 * Migration 0167 achieves that by writing a tombstone for every coded default
 * the stored array omitted, so this test reproduces the migration's two writes
 * (content rows + tombstones) and compares against the OLD wholesale semantics,
 * which are re-stated here as the two-line function they were.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db/client";
import { recipe } from "@/lib/db/schema";
import { RECIPE_DEFAULTS } from "@/lib/recipes/catalog";
import { defaultStoredRecipes, resolveStoredRecipes } from "@/lib/recipes/resolve";
import { invalidateRecipeCache, loadRecipeRows, replaceRecipeCatalog } from "@/lib/recipes/store";
import type { StoredRecipe } from "@/lib/recipes/types";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.delete(recipe);
  invalidateRecipeCache();
});

/** The retired `recipe_override` resolution: null ⇒ defaults, any list ⇒ replace. */
function legacyResolve(stored: StoredRecipe[] | null): StoredRecipe[] {
  return stored == null ? defaultStoredRecipes("sv") : stored;
}

/**
 * What migration 0167 writes for a given stored array: one content row per
 * element (ordinality ⇒ position) plus a tombstone for every coded default the
 * array omitted.
 */
async function applyMigrationTo(stored: StoredRecipe[]): Promise<void> {
  const now = new Date();
  const kept = new Set(stored.map((r) => r.id));
  await db
    .insert(recipe)
    .values([
      ...stored.map((r, position) => ({ ...r, position, deletedAt: null })),
      ...RECIPE_DEFAULTS.flatMap((coded, position) =>
        kept.has(coded.id) ? [] : [{ id: coded.id, position, requiresTools: [], deletedAt: now }],
      ),
    ]);
  invalidateRecipeCache();
}

describe("recipe overlay — migration equivalence", () => {
  const cases: Record<string, StoredRecipe[]> = {
    "the untouched default catalog, saved verbatim": defaultStoredRecipes("sv"),
    "a subset with two defaults dropped": defaultStoredRecipes("sv").filter(
      (r) => r.id !== "overview" && r.id !== "factcheck",
    ),
    "defaults plus a house recipe": [
      ...defaultStoredRecipes("sv"),
      { id: "hus", command: "/hus", title: "Hus", body: "Om {{q}}.", requiresTools: [] },
    ],
    "an edited default in place": defaultStoredRecipes("sv").map((r) =>
      r.id === "overview" ? { ...r, title: "Vår lägesbild", body: "Ge {{ämne}} nu." } : r,
    ),
    "the empty array (explicitly no recipes)": [],
  };

  for (const [name, stored] of Object.entries(cases)) {
    it(`matches the pre-migration effective list — ${name}`, async () => {
      await applyMigrationTo(stored);
      const after = resolveStoredRecipes("sv", await loadRecipeRows());
      expect(after).toEqual(legacyResolve(stored));
    });
  }

  it("an unmigrated/absent overlay resolves to the coded defaults", async () => {
    expect(resolveStoredRecipes("sv", await loadRecipeRows())).toEqual(legacyResolve(null));
  });
});

describe("replaceRecipeCatalog", () => {
  it("stores content rows plus tombstones for the dropped defaults", async () => {
    await replaceRecipeCatalog([
      { id: "hus", command: "/hus", title: "Hus", body: "Om {{q}}.", requiresTools: [] },
    ]);
    const rows = await loadRecipeRows();
    expect(rows.filter((r) => r.deletedAt === null).map((r) => r.id)).toEqual(["hus"]);
    expect(
      rows
        .filter((r) => r.deletedAt !== null)
        .map((r) => r.id)
        .sort(),
    ).toEqual(RECIPE_DEFAULTS.map((r) => r.id).sort());
    expect(resolveStoredRecipes("sv", rows).map((r) => r.id)).toEqual(["hus"]);
  });

  it("null clears the overlay back to the coded defaults", async () => {
    await replaceRecipeCatalog([
      { id: "hus", command: "/hus", title: "Hus", body: "Om {{q}}.", requiresTools: [] },
    ]);
    await replaceRecipeCatalog(null);
    expect(await loadRecipeRows()).toEqual([]);
    expect(resolveStoredRecipes("sv", await loadRecipeRows())).toEqual(defaultStoredRecipes("sv"));
  });

  it("saving the effective list back is a no-op on the effective list (round-trip)", async () => {
    const first = resolveStoredRecipes("sv", await loadRecipeRows());
    await replaceRecipeCatalog(first);
    expect(resolveStoredRecipes("sv", await loadRecipeRows())).toEqual(first);
  });
});
