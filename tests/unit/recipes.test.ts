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
import type { StoredRecipe } from "@/lib/recipes/types";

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

  it("null override ⇒ defaults; a list (even empty) ⇒ wholesale replace", () => {
    expect(resolveStoredRecipes("en", null).length).toBeGreaterThan(0);
    expect(resolveStoredRecipes("en", [])).toEqual([]);
    const custom: StoredRecipe[] = [
      { id: "x", command: "/x", title: "X", body: "Do {{thing}}.", requiresTools: [] },
    ];
    expect(resolveStoredRecipes("en", custom)).toEqual(custom);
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

  it("applies an operator override (same store both projectors read)", () => {
    const override: StoredRecipe[] = [
      { id: "house", command: "/house", title: "House", body: "About {{q}}.", requiresTools: [] },
    ];
    expect(recipePromptDefs(["search_knowledge"], "en", override).map((d) => d.name)).toEqual([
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

  it("the SAME override drives both projectors (the unification invariant)", () => {
    const override: StoredRecipe[] = [
      { id: "house", command: "/house", title: "House", body: "About {{q}}.", requiresTools: [] },
    ];
    const owui = recipesForOpenWebUi("en", override, new Set());
    const mcp = recipePromptDefs([], "en", override);
    expect(owui.map((r) => r.command)).toEqual(["/house"]);
    expect(mcp.map((d) => d.name)).toEqual(["house"]);
  });
});
