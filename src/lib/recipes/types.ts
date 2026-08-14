/**
 * Vendor-neutral "recipe" model — the single source for curated prompt recipes
 * that Ladan exposes through BOTH integrations:
 *   - native MCP `prompts` (Eneo, Claude, Cursor, agents) via the MCP projection
 *   - OpenWebUI slash-command presets via the OpenWebUI projection
 *
 * A recipe is a named, tool-gated instruction template with `{{var}}`
 * placeholders. The placeholders ARE the parameters: the MCP projection derives
 * structured prompt arguments from them and substitutes server-side; the
 * OpenWebUI projection leaves them literal for OpenWebUI to fill. One authoring
 * model, two transports — so an org switching between Eneo and OpenWebUI sees the
 * same recipes.
 */
import type { AppLocale } from "@/i18n/routing";

/**
 * Bilingual code default. Titles/commands/bodies are END-USER/LLM-facing content
 * shown in the org's language (like `openwebui/defaults.ts`), NOT operator chrome
 * — so they live here in code per locale, not in the next-intl catalogs.
 */
export type Recipe = {
  /** Stable key — the MCP prompt `name` and the OpenWebUI reconciliation key. */
  id: string;
  /** ANY-OF tool-kind gate: the recipe is offered iff ≥1 of these is present (empty ⇒ always). */
  requiresTools: string[];
  title: Record<AppLocale, string>;
  /** OpenWebUI slash-command, e.g. "/overview". */
  command: Record<AppLocale, string>;
  /** Instruction template with `{{var}}` placeholders. */
  body: Record<AppLocale, string>;
};

/**
 * Single-language form: both the operator-stored override shape (what the
 * `/prompts` editor persists and the management MCP accepts) and the resolved
 * shape the two projectors consume. A code default is projected to this via
 * `projectRecipe(recipe, locale)`.
 */
export type StoredRecipe = {
  id: string;
  command: string;
  title: string;
  /** Instruction template with `{{var}}` placeholders. */
  body: string;
  requiresTools: string[];
};

/**
 * One `recipe` overlay row as stored. Content columns are null exactly on a
 * **tombstone** — a coded default the operator removed, kept so the removal
 * survives a release that still ships the default. `resolveStoredRecipes` merges
 * these over the coded catalog.
 */
export type RecipeRow = {
  id: string;
  position: number;
  command: string | null;
  title: string | null;
  body: string | null;
  requiresTools: string[];
  deletedAt: Date | null;
};
