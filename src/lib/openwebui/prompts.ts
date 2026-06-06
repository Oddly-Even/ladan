/**
 * Prompt reconciliation helpers shared by the MCP ops (`ops.ts`) and the pairing
 * flow (`pairing.ts`). OpenWebUI's write/delete prompt routes are keyed by a
 * server-assigned UUID, but the *stable* identity Ladan reasons about is the
 * `command` (its unique key). These helpers resolve `command` → `id` from the
 * live list, so provisioning is idempotent (upsert by command) and teardown is
 * scoped to exactly the commands Ladan installed.
 */
import type { OpenWebUiClient } from "./client";
import type { PromptRecipe } from "./defaults";

/** Find the server id of the prompt with this command, or null if absent. */
export async function findPromptIdByCommand(
  client: OpenWebUiClient,
  command: string,
): Promise<string | null> {
  const existing = await client.listPrompts();
  const match = existing.find((p) => p.command === command);
  return match && typeof match.id === "string" ? match.id : null;
}

/**
 * Upsert each recipe by command: update the existing prompt in place (by id) or
 * create it. Returns the commands written. One list call up front keeps it to a
 * single read regardless of recipe count.
 */
export async function upsertPrompts(
  client: OpenWebUiClient,
  recipes: PromptRecipe[],
): Promise<string[]> {
  const existing = await client.listPrompts();
  const idByCommand = new Map<string, string>();
  for (const p of existing) {
    if (typeof p.id === "string") idByCommand.set(p.command, p.id);
  }
  for (const recipe of recipes) {
    const id = idByCommand.get(recipe.command);
    if (id) {
      await client.updatePrompt(id, recipe);
    } else {
      await client.createPrompt(recipe);
    }
  }
  return recipes.map((r) => r.command);
}

/** Delete the prompts with these commands (by resolved id). Missing ones are skipped. */
export async function removePromptsByCommand(
  client: OpenWebUiClient,
  commands: string[],
): Promise<void> {
  if (commands.length === 0) return;
  const wanted = new Set(commands);
  const existing = await client.listPrompts();
  for (const p of existing) {
    if (wanted.has(p.command) && typeof p.id === "string") {
      await client.deletePrompt(p.id);
    }
  }
}
