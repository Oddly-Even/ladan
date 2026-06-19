import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * Segmented KPI panel — a single Card split into hairline-divided cells, used
 * for the headline metric strip on /costs and /sources. One cohesive surface
 * (vs. a row of separate cards) so the figures read as one summary.
 */
export function KpiGrid({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <Card
      className={cn(
        "divide-border grid grid-cols-2 divide-x divide-y overflow-hidden p-0 lg:grid-cols-4 lg:divide-y-0",
        className,
      )}
    >
      {children}
    </Card>
  );
}

/** Shared big-number styling for a KpiCell value. */
export const KPI_VALUE_CLASS =
  "font-heading text-[38px] leading-[1] font-bold tracking-[-0.02em] tabular-nums";

export function KpiCell({
  icon,
  label,
  value,
  sub,
  footer,
  href,
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  footer?: ReactNode;
  /** When set, the whole cell becomes a locale-aware link with a hover wash. */
  href?: string;
}) {
  const body = (
    <div className="flex h-full flex-col gap-2 px-5 py-4">
      <div className="flex items-center justify-between gap-2">
        <div className="text-muted-foreground flex items-center gap-1.5 font-mono text-[10.5px] tracking-[0.07em] uppercase">
          {icon}
          <span>{label}</span>
        </div>
        {href ? (
          <ArrowRight
            className="text-muted-foreground size-4 shrink-0 opacity-0 transition-opacity group-hover:opacity-100"
            strokeWidth={1.75}
          />
        ) : null}
      </div>
      <div className="text-foreground">{value}</div>
      {sub ? <div className="text-muted-foreground text-[12px] leading-snug">{sub}</div> : null}
      {footer ? <div>{footer}</div> : null}
    </div>
  );

  return href ? (
    <Link href={href} className="group hover:bg-surface-2 block transition-colors">
      {body}
    </Link>
  ) : (
    body
  );
}
