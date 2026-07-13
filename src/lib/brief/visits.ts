/**
 * Brief visit tracking — the dateline's "sedan du var här i fredags" anchor.
 *
 * Two columns on `user`: `brief_last_visit_at` (every render bumps it) and
 * `brief_prev_visit_at` (the last visit on an EARLIER reporting day). The
 * single-statement CASE promotes last→prev only on the first visit of a new
 * reporting day, so the dateline stays stable across same-day refreshes and
 * concurrent renders can't corrupt it (worst case both see the same prev —
 * correct).
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { user } from "@/lib/db/schema";
import { dayStart, REPORTING_TIME_ZONE } from "@/lib/usage/period";

/**
 * Record a brief visit and return the previous-earlier-day visit (post-update,
 * i.e. today's first visit already promoted). Best-effort: a failure falls
 * back to "first visit" rather than blocking the page.
 */
export async function recordBriefVisit(userId: string, now: Date = new Date()) {
  const start = dayStart(now);
  try {
    const [row] = await db
      .update(user)
      .set({
        briefPrevVisitAt: sql`CASE WHEN ${user.briefLastVisitAt} < ${start} THEN ${user.briefLastVisitAt} ELSE ${user.briefPrevVisitAt} END`,
        briefLastVisitAt: now,
      })
      .where(eq(user.id, userId))
      .returning({ prevVisitAt: user.briefPrevVisitAt });
    return { prevVisitAt: row?.prevVisitAt ?? null };
  } catch {
    return { prevVisitAt: null };
  }
}

/**
 * How the dateline should phrase the gap. Pure date math in the reporting
 * timezone; the composer maps the shape onto i18n keys.
 *
 *  - `firstVisit`   — never been here before.
 *  - `yesterday`    — previous visit was the reporting day before this one.
 *  - `weekday`      — 2–6 days ago: "i fredags" (0 = Sunday … 6 = Saturday).
 *  - `date`         — a week or more: spell out the date.
 */
export type DatelineGap =
  | { kind: "firstVisit" }
  | { kind: "yesterday" }
  | { kind: "weekday"; weekday: number; at: Date }
  | { kind: "date"; at: Date };

export function datelineGap(now: Date, prevVisitAt: Date | null, tz?: string): DatelineGap {
  if (!prevVisitAt) return { kind: "firstVisit" };
  const DAY_MS = 86_400_000;
  // Whole reporting days between the two visits' day starts.
  const days = Math.round(
    (dayStart(now, tz).getTime() - dayStart(prevVisitAt, tz).getTime()) / DAY_MS,
  );
  if (days <= 1) return { kind: "yesterday" };
  if (days <= 6)
    return { kind: "weekday", weekday: zonedWeekday(prevVisitAt, tz), at: prevVisitAt };
  return { kind: "date", at: prevVisitAt };
}

/** 0 = Sunday … 6 = Saturday, as seen in the reporting timezone. */
function zonedWeekday(instant: Date, tz?: string): number {
  const name = new Intl.DateTimeFormat("en-US", {
    timeZone: tz ?? REPORTING_TIME_ZONE,
    weekday: "short",
  }).format(instant);
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(name);
}
