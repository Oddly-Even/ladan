"use client";

import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export function ChartCard({
  title,
  subtitle,
  stat,
  loading,
  empty,
  emptyMessage,
  footer,
  children,
}: {
  title: string;
  subtitle: string;
  /** Right-aligned summary stat shown beside the title (e.g. "149 ok · 15 fel"). */
  stat?: React.ReactNode;
  loading?: boolean;
  empty?: boolean;
  emptyMessage?: string;
  /** Rendered below the chart region — the axis-less time markers (-24h / -12h / nu). */
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Card className="flex flex-col gap-2 px-4 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <div>
          <h3 className="text-foreground text-sm font-medium tracking-[-0.01em]">{title}</h3>
          <p className="text-muted-foreground text-[11px]">{subtitle}</p>
        </div>
        {stat ? (
          <span className="text-muted-foreground shrink-0 font-mono text-[11px]">{stat}</span>
        ) : null}
      </div>
      {loading ? (
        <Skeleton className="h-[200px] w-full" />
      ) : empty ? (
        <div className="flex h-[200px] items-center justify-center">
          <p className="text-muted-foreground text-[12px]">{emptyMessage}</p>
        </div>
      ) : (
        <>
          <div className="h-[200px]">{children}</div>
          {footer}
        </>
      )}
    </Card>
  );
}
