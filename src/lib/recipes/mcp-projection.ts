/**
 * MCP projection of the neutral recipe catalog → MCP `prompts`. Each recipe
 * becomes a registerable prompt: arguments are derived from the body's `{{var}}`
 * placeholders (`argsFromBody`), and `build()` substitutes them server-side into a
 * single user-message prompt. Tool-gating uses the same ANY-OF predicate as the
 * OpenWebUI projection, so a recipe is offered iff this grant exposes a backing
 * tool.
 *
 * The `PromptDefinition` shape lives here (the single MCP-prompt contract);
 * `src/lib/mcp/prompts.ts` is a thin adapter that supplies locale + overrides.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GetPromptResult } from "@modelcontextprotocol/sdk/types.js";
import type { AppLocale } from "@/i18n/routing";
import { argsFromBody, substituteVars } from "./args";
import { recipeAvailable, resolveStoredRecipes } from "./resolve";
import type { RecipeRow, StoredRecipe } from "./types";

/** A registerable MCP prompt — mirrors `ToolDefinition`'s `register(server)` shape. */
export type PromptDefinition = {
  name: string;
  title: string;
  description: string;
  register(server: McpServer): void;
};

function buildResult(
  recipe: StoredRecipe,
  args: Record<string, string | undefined>,
): GetPromptResult {
  return {
    description: recipe.title,
    messages: [
      { role: "user", content: { type: "text", text: substituteVars(recipe.body, args) } },
    ],
  };
}

function toDefinition(recipe: StoredRecipe): PromptDefinition {
  const argsSchema: z.ZodRawShape = Object.fromEntries(
    argsFromBody(recipe.body).map((name) => [name, z.string().describe(`Value for ${name}.`)]),
  );
  return {
    name: recipe.id,
    title: recipe.title,
    description: recipe.title,
    register(server: McpServer) {
      server.registerPrompt(
        recipe.id,
        { title: recipe.title, description: recipe.title, argsSchema },
        (args) => buildResult(recipe, args as Record<string, string | undefined>),
      );
    },
  };
}

/**
 * The MCP prompt definitions a server should expose, given its effective tool
 * kinds, the request locale, and the stored recipe overlay (empty ⇒ defaults).
 */
export function recipePromptDefs(
  toolKinds: string[],
  locale: AppLocale,
  rows: readonly RecipeRow[] | null | undefined,
): PromptDefinition[] {
  const kinds = new Set(toolKinds.filter(Boolean));
  return resolveStoredRecipes(locale, rows)
    .filter((r) => recipeAvailable(r, kinds))
    .map(toDefinition);
}
