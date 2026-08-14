/**
 * Vendor-neutral recipe catalog — pure resolution, arg derivation, tool-gating,
 * and both projectors (MCP + OpenWebUI) project the SAME catalog identically.
 */
import { describe, expect, it } from "vitest";

import { argsFromBody, substituteVars } from "@/lib/recipes/args";
import {
  defaultStoredRecipes,
  idFromCommand,
  recipeAvailable,
  resolveStoredRecipes,
} from "@/lib/recipes/resolve";
import { recipePromptDefs } from "@/lib/recipes/mcp-projection";
import { recipesForOpenWebUi } from "@/lib/openwebui/recipe-projection";
import { RECIPE_DEFAULTS } from "@/lib/recipes/catalog";
import type { RecipeRow } from "@/lib/recipes/types";

/** A content overlay row; `position` defaults past the coded catalog (appends). */
function row(r: Partial<RecipeRow> & Pick<RecipeRow, "id">): RecipeRow {
  return {
    position: RECIPE_DEFAULTS.length,
    command: `/${r.id}`,
    title: r.id,
    body: `Do {{thing}} for ${r.id}.`,
    requiresTools: [],
    deletedAt: null,
    ...r,
  };
}

/** A tombstone row: the operator removed this coded default. */
function tombstone(id: string): RecipeRow {
  return {
    id,
    position: 0,
    command: null,
    title: null,
    body: null,
    requiresTools: [],
    deletedAt: new Date("2026-08-12T00:00:00Z"),
  };
}

describe("argsFromBody / substituteVars", () => {
  it("extracts distinct vars in order, unicode-aware, whitespace-tolerant", () => {
    expect(argsFromBody("Compare {{ a }} and {{b}} and {{a}}.")).toEqual(["a", "b"]);
    expect(argsFromBody("Ge en lägesbild om {{ämne}}.")).toEqual(["ämne"]);
    expect(argsFromBody("no vars here")).toEqual([]);
  });

  it("substitutes provided vars and leaves missing ones literal", () => {
    expect(substituteVars("Overview of {{topic}}.", { topic: "waste" })).toBe("Overview of waste.");
    expect(substituteVars("Overview of {{topic}}.", {})).toBe("Overview of {{topic}}.");
  });
});

describe("resolveStoredRecipes", () => {
  it("projects the bilingual defaults to a locale", () => {
    const sv = defaultStoredRecipes("sv");
    const overview = sv.find((r) => r.id === "overview")!;
    expect(overview.command).toBe("/lägesbild");
    expect(overview.title).toBe("Lägesbild");
    expect(argsFromBody(overview.body)).toEqual(["ämne"]);

    const en = defaultStoredRecipes("en");
    expect(en.find((r) => r.id === "overview")!.command).toBe("/overview");
  });

  it("no overlay ⇒ the coded defaults, in catalog order", () => {
    const ids = (rows: RecipeRow[] | null) => resolveStoredRecipes("en", rows).map((r) => r.id);
    const coded = RECIPE_DEFAULTS.map((r) => r.id);
    expect(ids(null)).toEqual(coded);
    expect(ids([])).toEqual(coded);
  });

  it("a row overrides the coded default with the same id IN PLACE", () => {
    const codedIndex = RECIPE_DEFAULTS.findIndex((r) => r.id === "overview");
    const effective = resolveStoredRecipes("en", [
      row({ id: "overview", position: codedIndex, title: "Vår lägesbild", command: "/lägesbild" }),
    ]);
    expect(effective.map((r) => r.id)).toEqual(RECIPE_DEFAULTS.map((r) => r.id));
    expect(effective[codedIndex]).toMatchObject({
      id: "overview",
      title: "Vår lägesbild",
      command: "/lägesbild",
    });
  });

  it("a tombstone suppresses a coded default", () => {
    const ids = resolveStoredRecipes("en", [tombstone("overview")]).map((r) => r.id);
    expect(ids).not.toContain("overview");
    expect(ids).toHaveLength(RECIPE_DEFAULTS.length - 1);
  });

  it("a row with an unknown id appends, ordered by position", () => {
    const effective = resolveStoredRecipes("en", [
      row({ id: "house", position: 99 }),
      row({ id: "barn", position: 98 }),
    ]);
    expect(effective.slice(-2).map((r) => r.id)).toEqual(["barn", "house"]);
    expect(effective).toHaveLength(RECIPE_DEFAULTS.length + 2);
  });

  it("an orphan tombstone (no such coded default) is ignored", () => {
    const effective = resolveStoredRecipes("en", [tombstone("gone_upstream")]);
    expect(effective.map((r) => r.id)).toEqual(RECIPE_DEFAULTS.map((r) => r.id));
  });

  it("tombstoning every coded default yields the empty catalog", () => {
    expect(
      resolveStoredRecipes(
        "en",
        RECIPE_DEFAULTS.map((r) => tombstone(r.id)),
      ),
    ).toEqual([]);
  });

  it("a NEW coded default reaches a customized deployment (bundle-add mechanic)", () => {
    // The old wholesale array suppressed upstream additions forever; the overlay
    // keeps every default the operator did not explicitly remove.
    const customized = RECIPE_DEFAULTS.slice(0, 3).map((r, position) =>
      row({ id: r.id, position }),
    );
    const ids = resolveStoredRecipes("en", customized).map((r) => r.id);
    for (const coded of RECIPE_DEFAULTS) expect(ids).toContain(coded.id);
  });
});

describe("idFromCommand", () => {
  it("derives a stable id from the slash-command, keeping unicode letters", () => {
    expect(idFromCommand("/overview")).toBe("overview");
    expect(idFromCommand("/whats-new")).toBe("whats_new");
    expect(idFromCommand("/lägesbild")).toBe("lägesbild");
    expect(idFromCommand("  /My Recipe!  ")).toBe("my_recipe");
  });
});

describe("recipeAvailable (ANY-OF gating)", () => {
  it("is true when any required tool is present, or when none are required", () => {
    expect(recipeAvailable({ requiresTools: [] }, new Set())).toBe(true);
    expect(recipeAvailable({ requiresTools: ["overview"] }, new Set(["overview"]))).toBe(true);
    expect(
      recipeAvailable(
        { requiresTools: ["deep_research", "deep_retrieve"] },
        new Set(["deep_retrieve"]),
      ),
    ).toBe(true);
    expect(
      recipeAvailable({ requiresTools: ["search_eservices"] }, new Set(["search_knowledge"])),
    ).toBe(false);
  });
});

describe("MCP projection", () => {
  it("gates recipes by effective tool kinds", () => {
    const names = (kinds: string[]) => recipePromptDefs(kinds, "en", null).map((d) => d.name);
    expect(names(["search_knowledge"])).toEqual(["grounded_answer", "factcheck"]);
    expect(names(["overview"])).toEqual(["overview", "research"]);
    expect(names(["deep_retrieve"])).toEqual(["research"]);
    expect(names(["list_recent_changes"])).toEqual(["whats_new"]);
    expect(names(["search_eservices"])).toEqual(["eservices"]);
    expect(names(["grounding", "ask_user"])).toEqual([]);
  });

  it("localizes the prompt title", () => {
    const [overview] = recipePromptDefs(["overview"], "sv", null);
    expect(overview?.name).toBe("overview");
    expect(overview?.title).toBe("Lägesbild");
  });

  it("applies the operator overlay (same store both projectors read)", () => {
    // Tombstone the ungated defaults so only the operator's own recipe survives
    // the `search_knowledge` gate.
    const overlay: RecipeRow[] = [
      ...RECIPE_DEFAULTS.map((r) => tombstone(r.id)),
      row({ id: "house", command: "/house", title: "House", body: "About {{q}}." }),
    ];
    expect(recipePromptDefs(["search_knowledge"], "en", overlay).map((d) => d.name)).toEqual([
      "house",
    ]);
  });
});

describe("OpenWebUI projection", () => {
  it("maps body→content and gates by available tools, mirroring the MCP set", () => {
    const recipes = recipesForOpenWebUi("en", null, new Set(["overview"]));
    expect(recipes.map((r) => r.command)).toEqual(["/overview", "/research"]);
    expect(recipes[0]).toMatchObject({ command: "/overview", title: "Knowledge overview" });
    expect(recipes[0]?.content).toContain("{{topic}}");
  });

  it("the SAME overlay drives both projectors (the unification invariant)", () => {
    const overlay: RecipeRow[] = [
      ...RECIPE_DEFAULTS.map((r) => tombstone(r.id)),
      row({ id: "house", command: "/house", title: "House", body: "About {{q}}." }),
    ];
    const owui = recipesForOpenWebUi("en", overlay, new Set());
    const mcp = recipePromptDefs([], "en", overlay);
    expect(owui.map((r) => r.command)).toEqual(["/house"]);
    expect(mcp.map((d) => d.name)).toEqual(["house"]);
  });
});
