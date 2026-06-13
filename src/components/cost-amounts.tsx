import { cn } from "@/lib/utils";
import { formatCost } from "@/lib/format";

export type CostAmount = { currency: string; costTotal: number };

/** The next-intl formatter shape `formatCost` needs — `getFormatter()` or `useFormatter()`. */
type CostFormatter = Parameters<typeof formatCost>[2];

/**
 * Renders a per-currency cost. Ladan never sums across currencies, so a cost can
 * carry several figures. The largest currency shows prominently; any others
 * render as smaller, muted `+amount` lines below (stacked) or beside (inline) it,
 * instead of an ambiguous `"0,13 € · < 0,01 kr"` middot join. The common case is
 * a single currency, which is just the one figure.
 *
 * Pure (no hooks), so it renders in both server and client components. `amounts`
 * is assumed largest-first (the `summary.ts` rollups already sort that way).
 */
export function CostAmounts({
  amounts,
  formatter,
  inline = false,
  align = "start",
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
  empty?: React.ReactNode;
  /** Applied to the primary figure so a metric tile can keep its big font. */
  primaryClassName?: string;
  className?: string;
}) {
  if (amounts.length === 0) return <span className={className}>{empty}</span>;
  const [primary, ...rest] = amounts;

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
