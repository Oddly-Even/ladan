/**
 * Persistence for the goal-funnel example override (the `goal_example_setting`
 * singleton). Mirrors `recipes/store.ts`: a best-effort read (an unmigrated DB or
 * read error resolves to "no override" ⇒ coded defaults, so the wizard never
 * breaks on a content-read failure) plus a full-replace upsert. A small module
 * cache is invalidated on write — the goal funnel reads this in the app layout on
 * every render.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { goalExampleSetting } from "@/lib/db/schema";
import type { GoalExample } from "./types";

const SINGLETON_ID = "singleton";

/** `null` ⇒ no override stored (use coded defaults); a list ⇒ wholesale replace. */
export type GoalExampleOverride = GoalExample[] | null;

let cache: { value: GoalExampleOverride } | null = null;

/** Drop the cached override — call after a write so the next read reflects it. */
export function invalidateGoalExampleCache(): void {
  cache = null;
}

/** The stored override, or `null` when none is set. Best-effort + cached. */
export async function loadGoalExampleOverride(): Promise<GoalExampleOverride> {
  if (cache) return cache.value;
  let value: GoalExampleOverride = null;
  try {
    const [row] = await db
      .select({ examples: goalExampleSetting.examples })
      .from(goalExampleSetting)
      .where(eq(goalExampleSetting.id, SINGLETON_ID))
      .limit(1);
    value = row?.examples ?? null;
  } catch {
    value = null;
  }
  cache = { value };
  return value;
}

/** Upsert the singleton override (full replace). `null` resets to coded defaults. */
export async function upsertGoalExampleOverride(examples: GoalExampleOverride): Promise<void> {
  await db
    .insert(goalExampleSetting)
    .values({ id: SINGLETON_ID, examples, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: goalExampleSetting.id,
      set: { examples, updatedAt: new Date() },
    });
  invalidateGoalExampleCache();
}
