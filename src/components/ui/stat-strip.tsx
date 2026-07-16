import type { ComponentType, ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * A connected stat strip: a single card with thin dividers between tiles
 * (drawn by a `gap-px` over a `bg-border` backplate, so they read at any
 * breakpoint). Shared by the Webbkällor list summary, the source-detail
 * header, and the service page's Kvalitet section so every stat surface uses
 * the exact same chrome.
 */
export function StatStrip({
  cols,
  className,
  children,
}: {
  cols: 3 | 4 | 5;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Card className={cn("overflow-hidden p-0", className)}>
      <div
        className={cn(
          "bg-border grid gap-px sm:grid-cols-2",
          cols === 5 ? "lg:grid-cols-3 xl:grid-cols-5" : null,
          cols === 4 ? "xl:grid-cols-4" : null,
          cols === 3 ? "md:grid-cols-3" : null,
        )}
      >
        {children}
      </div>
    </Card>
  );
}

export function StatTile({
  icon: Icon,
  label,
  value,
  children,
}: {
  /** Optional leading glyph next to the label (used by the list summary). */
  icon?: ComponentType<{ className?: string; strokeWidth?: number }>;
  label: string;
  value: ReactNode;
  /** Sub-line under the value (status, context, cost). */
  children?: ReactNode;
}) {
  return (
    <div className="bg-card grid gap-1 px-4 py-3">
      <div className="text-muted-foreground flex items-center gap-1.5 text-[11px] tracking-wide uppercase">
        {Icon ? <Icon className="size-3.5" strokeWidth={1.5} aria-hidden /> : null}
        <span>{label}</span>
      </div>
      <div className="text-foreground text-[22px] leading-7 font-semibold tracking-[-0.015em]">
        {value}
      </div>
      <div className="min-h-[16px]">{children}</div>
    </div>
  );
}
