/**
 * Client-side parsing + bounds for the crawl-source configuration form. These
 * mirror the service-layer clamps and the Zod bounds in
 * `src/lib/schemas/crawl-source.ts` so the UI rejects/clamps the same values
 * the API does. Shared by every surface that edits a crawl config: the
 * new-collection wizard, the add-source dialog, and the source-settings form.
 */

// Refresh-cadence bounds (minutes). Mirror the service-layer clamp.
export const DEFAULT_REFRESH_MINUTES = 1440;
export const MIN_REFRESH_MINUTES = 5;
export const MAX_REFRESH_MINUTES = 60 * 24 * 30;

// Rate-limit bounds. Mirror the values the crawl runner accepts.
export const MAX_RPM = 600;
export const MAX_REQUEST_DELAY_SECONDS = 300;

/** Split a textarea into deduped, trimmed, non-empty glob lines. */
export function parsePatternLines(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  );
}

/** Empty input → null ("use default"); otherwise a bounded integer. */
export function parseOptionalRate(value: string, min: number, max: number): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(n)) return null;
  return Math.min(Math.max(n, min), max);
}

/** Empty/invalid → undefined (omit, service defaults to 1440); else clamped. */
export function parseInterval(value: string): number | undefined {
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(n)) return undefined;
  return Math.min(Math.max(n, MIN_REFRESH_MINUTES), MAX_REFRESH_MINUTES);
}
