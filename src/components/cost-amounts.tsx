import { cn } from "@/lib/utils";
import { formatCost } from "@/lib/format";

export type CostAmount = { currency: string; costTotal: number };

/** The next-intl formatter shape `formatCost` needs — `getFormatter()` or `useFormatter()`. */
type CostFormatter = Parameters<typeof formatCost>[2];

/**
 * Split a formatted currency string into its numeric core and its unit
 * (symbol/code, leading or trailing), so a KPI tile can render the number big
 * and the unit small. Falls back to the whole string for non-numeric outputs
 * like "< 0,01 kr".
 */
function splitCurrency(formatted: string): { num: string; unit: string; leading: boolean } | null {
  if (formatted.includes("<")) return null;
  const m = formatted.match(/-?\d[\d\s .,]*\d|\d/);
  if (!m) return null;
  const num = m[0];
  const start = m.index ?? 0;
  const before = formatted.slice(0, start).trim();
  const after = formatted.slice(start + num.length).trim();
  return { num, unit: before || after, leading: Boolean(before) };
}

/**
 * Renders a per-currency cost. Ladan never sums across currencies, so a cost can
 * carry several figures. The largest currency shows prominently; any others
 * render as smaller, muted `+amount` lines below (stacked) or beside (inline) it,
 * instead of an ambiguous `"0,13 € · < 0,01 kr"` middot join. The common case is
 * a single currency, which is just the one figure.
 *
 * `size="kpi"` renders the primary figure as a big display numeral with a
 * smaller muted currency unit and the remainder currencies inline beside it —
 * the headline-tile layout. `primaryClassName` styles the big numeral.
 *
 * Pure (no hooks), so it renders in both server and client components. `amounts`
 * is assumed largest-first (the `summary.ts` rollups already sort that way).
 */
export function CostAmounts({
  amounts,
  formatter,
  inline = false,
  align = "start",
  size,
  empty = "—",
  primaryClassName,
  className,
}: {
  amounts: CostAmount[];
  formatter: CostFormatter;
  /** One line (subtitle, capex/opex header) instead of stacked. */
  inline?: boolean;
  /** Stacked alignment — use "end" inside right-aligned table cells. */
  align?: "start" | "end";
  /** "kpi" → big numeral + small unit, remainders inline beside it. */
  size?: "kpi";
  empty?: React.ReactNode;
  /** Applied to the primary figure so a metric tile can keep its big font. */
  primaryClassName?: string;
  className?: string;
}) {
  if (amounts.length === 0) return <span className={className}>{empty}</span>;
  const [primary, ...rest] = amounts;

  if (size === "kpi") {
    const formatted = formatCost(primary!.costTotal, primary!.currency, formatter);
    const parts = splitCurrency(formatted);
    const unit = (
      <span className="text-muted-foreground ml-1 text-[18px] font-medium">{parts?.unit}</span>
    );
    return (
      <span className={cn("inline-flex flex-wrap items-baseline gap-x-2", className)}>
        <span className="inline-flex items-baseline">
          {parts?.leading ? (
            <span className="text-muted-foreground mr-1 text-[18px] font-medium">{parts.unit}</span>
          ) : null}
          <span className={primaryClassName}>{parts ? parts.num : formatted}</span>
          {parts && !parts.leading ? unit : null}
        </span>
        {rest.map((a) => (
          <span key={a.currency} className="text-muted-foreground text-[14px] tabular-nums">
            +{formatCost(a.costTotal, a.currency, formatter)}
          </span>
        ))}
      </span>
    );
  }

  return (
    <span
      className={cn(
        inline
          ? "inline-flex flex-wrap items-baseline gap-x-1.5"
          : ["inline-flex flex-col", align === "end" ? "items-end" : "items-start"],
        className,
      )}
    >
      <span className={primaryClassName}>
        {formatCost(primary!.costTotal, primary!.currency, formatter)}
      </span>
      {rest.map((a) => (
        <span key={a.currency} className="text-muted-foreground text-[11px] tabular-nums">
          +{formatCost(a.costTotal, a.currency, formatter)}
        </span>
      ))}
    </span>
  );
}
