/**
 * The `morning_brief` cache — one row per (reporting day, locale) holding the
 * hydrated LLM layer. The deterministic brief is recomputed on every render;
 * only the enrichment is cached. A row is valid for the page when its
 * `factsSignature` matches the just-computed facts AND `status === "ready"`;
 * anything else renders templated and (re-)enqueues generation.
 */
import { and, eq, lt } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { morningBrief } from "@/lib/db/schema";
import type { BriefEnrichment } from "./types";

export type BriefLocale = "sv" | "en";
export type BriefCacheStatus = "pending" | "ready" | "failed";

export type BriefCacheRow = {
  day: string;
  locale: BriefLocale;
  factsSignature: string;
  status: BriefCacheStatus;
  enrichment: BriefEnrichment | null;
  generatedAt: Date | null;
};

export async function readBriefCache(
  day: string,
  locale: BriefLocale,
): Promise<BriefCacheRow | null> {
  const [row] = await db
    .select()
    .from(morningBrief)
    .where(and(eq(morningBrief.day, day), eq(morningBrief.locale, locale)))
    .limit(1);
  return row ?? null;
}

/** Claim (day, locale, signature) as pending before enqueueing generation. */
export async function markBriefPending(
  day: string,
  locale: BriefLocale,
  factsSignature: string,
): Promise<void> {
  await db
    .insert(morningBrief)
    .values({ day, locale, factsSignature, status: "pending", enrichment: null })
    .onConflictDoUpdate({
      target: [morningBrief.day, morningBrief.locale],
      set: { factsSignature, status: "pending", enrichment: null, updatedAt: new Date() },
    });
}

/** Worker write-back: the hydrated enrichment (ready) or a terminal failure. */
export async function writeBriefResult(
  day: string,
  locale: BriefLocale,
  factsSignature: string,
  enrichment: BriefEnrichment | null,
): Promise<void> {
  await db
    .insert(morningBrief)
    .values({
      day,
      locale,
      factsSignature,
      status: enrichment ? "ready" : "failed",
      enrichment,
      generatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [morningBrief.day, morningBrief.locale],
      set: {
        factsSignature,
        status: enrichment ? "ready" : "failed",
        enrichment,
        generatedAt: new Date(),
        updatedAt: new Date(),
      },
    });
}

/** Drop rows older than `keepDays` reporting days (day is YYYY-MM-DD, sortable). */
export async function pruneBriefCache(keepDays = 7, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - keepDays * 86_400_000).toISOString().slice(0, 10);
  const deleted = await db
    .delete(morningBrief)
    .where(lt(morningBrief.day, cutoff))
    .returning({ day: morningBrief.day });
  return deleted.length;
}
