/**
 * Locale-aware currency formatting that shows "< 0.01" for tiny non-zero
 * amounts instead of rounding to "0.00".
 *
 * Pass `format` from next-intl's `getFormatter()` / `useFormatter()`.
 */
export function formatCost(
  value: number,
  currency: string,
  formatter: { number: (...args: never[]) => string },
): string {
  const fmt = formatter.number as (v: number, o: Intl.NumberFormatOptions) => string;
  const opts: Intl.NumberFormatOptions = { style: "currency", currency, maximumFractionDigits: 2 };
  if (value > 0 && value < 0.01) {
    return `< ${fmt(0.01, opts)}`;
  }
  return fmt(value, opts);
}

/**
 * Format a duration in milliseconds as a compact human-readable string.
 *
 * Examples: "45 s", "12 min 3 s", "2 h 15 min", "3 d 4 h"
 */
export function formatDuration(ms: number | null): string {
  if (ms === null || ms < 0) return "—";

  const seconds = Math.floor(ms / 1_000);
  if (seconds < 60) return `${seconds} s`;

  const minutes = Math.floor(seconds / 60);
  const remSeconds = seconds % 60;
  if (minutes < 60) {
    return remSeconds > 0 ? `${minutes} min ${remSeconds} s` : `${minutes} min`;
  }

  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  if (hours < 24) {
    return remMinutes > 0 ? `${hours} h ${remMinutes} min` : `${hours} h`;
  }

  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days} d ${remHours} h` : `${days} d`;
}
