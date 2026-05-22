/**
 * Format a `numeric(18,8)` price string for display in editable inputs.
 * The DB pads stored values to 8 fractional digits ("0.02000000") which
 * makes the field unreadable; this strips trailing zeros but keeps at
 * least 2 fractional digits so prices read naturally ("2.50" not "2.5").
 *
 *   "2.50000000" → "2.50"
 *   "0.02000000" → "0.02"
 *   "0.07500000" → "0.075"
 *   "1.00000000" → "1.00"
 *   "0.00000123" → "0.00000123"
 *   null         → ""
 */
export function formatPriceForInput(raw: string | null): string {
  if (raw == null) return "";
  if (!raw.includes(".")) return `${raw}.00`;
  const [intPart, fracPart] = raw.split(".") as [string, string];
  const trimmedFrac = fracPart.replace(/0+$/, "");
  if (trimmedFrac.length === 0) return `${intPart}.00`;
  if (trimmedFrac.length === 1) return `${intPart}.${trimmedFrac}0`;
  return `${intPart}.${trimmedFrac}`;
}
