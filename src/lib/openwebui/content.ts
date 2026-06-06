/**
 * Deployment-wide curated content for OpenWebUI provisioning, with
 * override-with-default semantics: the operator edits a single `openwebui_content`
 * row (see the table in `db/schema.ts`), and any field left null falls back to the
 * coded default in `./defaults.ts`, resolved per the org's language + name.
 *
 * This module imports BOTH `./defaults` and the DB — never the reverse — so the
 * widely-imported `defaults.ts` gains no dependency and no module cycle forms.
 * `resolveOpenWebUiContent()` is the single source the pairing flow, the MCP ops,
 * and the UI read; `mergeOpenWebUiContent()` is the pure, unit-tested core.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { openwebuiContent } from "@/lib/db/schema";
import {
  defaultAssistantName,
  defaultAssistantSystemPrompt,
  defaultBannerContent,
  defaultPromptRecipes,
  defaultSuggestionPrompts,
  resolveOrgContext,
  type OrgContext,
  type PromptRecipe,
} from "./defaults";

export type BannerType = "info" | "warning" | "error" | "success";

/** The persisted overrides — every field nullable; null ⇒ use the coded default. */
export type OpenWebUiContentOverrides = {
  assistantName?: string | null;
  assistantSystemPrompt?: string | null;
  bannerContent?: string | null;
  bannerType?: BannerType | null;
  promptRecipes?: PromptRecipe[] | null;
  suggestionPrompts?: string[] | null;
};

/** The fully-resolved content the provisioning code consumes. */
export type EffectiveOpenWebUiContent = {
  promptRecipes: PromptRecipe[];
  assistantName: string;
  assistantSystemPrompt: string;
  suggestionPrompts: string[];
  bannerContent: string;
  bannerType: BannerType;
  language: OrgContext["language"];
  organizationName: string;
};

const SINGLETON_ID = "singleton";

/**
 * Merge overrides over the coded defaults (pure). A null/undefined field falls
 * back to the default generated for the org's language + name.
 */
export function mergeOpenWebUiContent(
  overrides: OpenWebUiContentOverrides,
  org: OrgContext,
): EffectiveOpenWebUiContent {
  const { language, organizationName } = org;
  return {
    promptRecipes: overrides.promptRecipes ?? defaultPromptRecipes(language),
    assistantName: overrides.assistantName ?? defaultAssistantName(language, organizationName),
    assistantSystemPrompt:
      overrides.assistantSystemPrompt ?? defaultAssistantSystemPrompt(language, organizationName),
    suggestionPrompts: overrides.suggestionPrompts ?? defaultSuggestionPrompts(language),
    bannerContent: overrides.bannerContent ?? defaultBannerContent(language, organizationName),
    bannerType: overrides.bannerType ?? "info",
    language,
    organizationName,
  };
}

/**
 * Load the singleton overrides. Best-effort: an unmigrated DB or read error
 * resolves to `{}` (all defaults), mirroring `resolveOrgContext` — provisioning
 * must never break because content overrides couldn't be read.
 */
export async function loadOpenWebUiContentOverrides(): Promise<OpenWebUiContentOverrides> {
  try {
    const [row] = await db
      .select()
      .from(openwebuiContent)
      .where(eq(openwebuiContent.id, SINGLETON_ID))
      .limit(1);
    if (!row) return {};
    return {
      assistantName: row.assistantName,
      assistantSystemPrompt: row.assistantSystemPrompt,
      bannerContent: row.bannerContent,
      bannerType: row.bannerType,
      promptRecipes: row.promptRecipes,
      suggestionPrompts: row.suggestionPrompts,
    };
  } catch {
    return {};
  }
}

/** Upsert the singleton overrides (full replace of the stored set). */
export async function upsertOpenWebUiContentOverrides(
  input: OpenWebUiContentOverrides,
): Promise<void> {
  const values = {
    assistantName: input.assistantName ?? null,
    assistantSystemPrompt: input.assistantSystemPrompt ?? null,
    bannerContent: input.bannerContent ?? null,
    bannerType: input.bannerType ?? null,
    promptRecipes: input.promptRecipes ?? null,
    suggestionPrompts: input.suggestionPrompts ?? null,
    updatedAt: new Date(),
  };
  await db
    .insert(openwebuiContent)
    .values({ id: SINGLETON_ID, ...values })
    .onConflictDoUpdate({ target: openwebuiContent.id, set: values });
}

/** The effective content (overrides merged over org-language defaults). */
export async function resolveOpenWebUiContent(): Promise<EffectiveOpenWebUiContent> {
  const [org, overrides] = await Promise.all([
    resolveOrgContext(),
    loadOpenWebUiContentOverrides(),
  ]);
  return mergeOpenWebUiContent(overrides, org);
}
