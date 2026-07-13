/**
 * The reporting window for cost figures. Two concerns live behind one type:
 *
 * - **Spend** (the dashboard card, the `/costs` KPIs, the by-feature and
 *   by-grant sections) is reported on a **calendar month** by default — that
 *   is what an operator compares against a budget or an invoice — with a
 *   rolling-30-day option for the at-a-glance "burn rate" view.
 * - **Cost caps** are a separate, enforcement concern and stay rolling-30-day
 *   wherever they appear (`src/lib/usage/cost-caps.ts`); they do NOT use this
 *   module.
 *
 * Month boundaries are timezone-sensitive: an event logged at 23:30 on the last
 * day of the month belongs to that month in Stockholm, not the next one in UTC.
 * We resolve boundaries in a single fixed reporting timezone (single-tenant per
 * deployment), overridable with the `REPORTING_TIME_ZONE` env var.
 */

/** A reporting window over `usage_event.ts`. */
export type CostPeriod =
  | { kind: "rolling"; days: number } // trailing window ending "now"
  | { kind: "month"; offset: number }; // 0 = current calendar month, 1 = previous, ...

export const ROLLING_30: CostPeriod = { kind: "rolling", days: 30 };
export const DEFAULT_PERIOD: CostPeriod = { kind: "month", offset: 0 };

/** IANA zone month boundaries are resolved in. Sweden-default, single value per deployment. */
export const REPORTING_TIME_ZONE = process.env.REPORTING_TIME_ZONE || "Europe/Stockholm";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Wall-clock parts of an instant, as seen in `tz`. */
function zonedParts(
  instant: Date,
  tz: string,
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  // Intl emits hour "24" for midnight in some engines; normalise to 0.
  const hour = get("hour") % 24;
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour,
    minute: get("minute"),
    second: get("second"),
  };
}

/**
 * The UTC instant for a given wall-clock time in `tz`, resolved via the zone's
 * offset at that instant. Accurate except inside the ~1h DST fold, which never
 * coincides with a month boundary (Stockholm switches at 01:00/03:00, not
 * midnight on the 1st), so it is exact for our use.
 */
function zonedTimeToInstant(
  year: number,
  month: number, // 1-12
  day: number,
  tz: string,
): Date {
  const asIfUtc = Date.UTC(year, month - 1, day, 0, 0, 0);
  const seen = zonedParts(new Date(asIfUtc), tz);
  const seenAsUtc = Date.UTC(
    seen.year,
    seen.month - 1,
    seen.day,
    seen.hour,
    seen.minute,
    seen.second,
  );
  const offset = seenAsUtc - asIfUtc; // how far tz wall-clock is ahead of UTC
  return new Date(asIfUtc - offset);
}

/** Start-of-day instant for the reporting day containing `ref` in `tz`. */
export function dayStart(ref: Date, tz: string = REPORTING_TIME_ZONE): Date {
  const { year, month, day } = zonedParts(ref, tz);
  return zonedTimeToInstant(year, month, day, tz);
}

/** The reporting day containing `ref`, as `YYYY-MM-DD` in `tz`. */
export function reportingDay(ref: Date, tz: string = REPORTING_TIME_ZONE): string {
  const { year, month, day } = zonedParts(ref, tz);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Start-of-month instant for the calendar month containing `ref`, shifted by `monthOffset`. */
function monthStart(ref: Date, monthOffset: number, tz: string): Date {
  const { year, month } = zonedParts(ref, tz); // month is 1-12
  // Normalise (year, month - 1 - monthOffset) back into a valid month.
  const zeroBased = month - 1 - monthOffset;
  const y = year + Math.floor(zeroBased / 12);
  const m = ((zeroBased % 12) + 12) % 12; // 0-11
  return zonedTimeToInstant(y, m + 1, 1, tz);
}

/** Current instant. Isolated so tests can inject a fixed clock. */
function now(): Date {
  return new Date();
}

/**
 * `[since, until)` bounds for the period. `until === null` means open-ended (up
 * to now) — true for the rolling window and the current calendar month.
 */
export function periodBounds(
  period: CostPeriod,
  ref: Date = now(),
): { since: Date; until: Date | null } {
  if (period.kind === "rolling") {
    return { since: new Date(ref.getTime() - period.days * DAY_MS), until: null };
  }
  const since = monthStart(ref, period.offset, REPORTING_TIME_ZONE);
  const until =
    period.offset === 0 ? null : monthStart(ref, period.offset - 1, REPORTING_TIME_ZONE);
  return { since, until };
}

/**
 * `[since, until)` bounds for the period immediately preceding `period`, used
 * for the period-over-period comparison: the previous calendar month, or days
 * 31-60 ago for the rolling window.
 */
export function comparisonBounds(
  period: CostPeriod,
  ref: Date = now(),
): { since: Date; until: Date } {
  if (period.kind === "rolling") {
    return {
      since: new Date(ref.getTime() - 2 * period.days * DAY_MS),
      until: new Date(ref.getTime() - period.days * DAY_MS),
    };
  }
  return {
    since: monthStart(ref, period.offset + 1, REPORTING_TIME_ZONE),
    until: monthStart(ref, period.offset, REPORTING_TIME_ZONE),
  };
}

/** How many past months the `/costs` month browser offers (current + this many back). */
export const BROWSEABLE_MONTHS = 12;

/**
 * Parse the `?period=` URL value: `rolling`/`30d` → rolling window; `month:N` →
 * the calendar month N back (clamped to the browseable range); anything else →
 * the current month (the default).
 */
export function parseCostPeriod(raw: string | undefined): CostPeriod {
  if (raw === "rolling" || raw === "30d") return ROLLING_30;
  if (raw && raw.startsWith("month:")) {
    const offset = Number(raw.slice("month:".length));
    if (Number.isInteger(offset) && offset > 0) {
      return { kind: "month", offset: Math.min(offset, BROWSEABLE_MONTHS - 1) };
    }
  }
  return DEFAULT_PERIOD;
}

/** The `?period=` URL value for a period. The default current month serializes to `month`. */
export function serializeCostPeriod(period: CostPeriod): string {
  if (period.kind === "rolling") return "rolling";
  return period.offset > 0 ? `month:${period.offset}` : "month";
}

/** The browseable periods for the `/costs` switch: each recent month then the rolling window. */
export function browseablePeriods(): CostPeriod[] {
  const months: CostPeriod[] = Array.from({ length: BROWSEABLE_MONTHS }, (_, offset) => ({
    kind: "month",
    offset,
  }));
  return [...months, ROLLING_30];
}
