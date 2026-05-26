"use client";

import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export function ChartCard({
  title,
  subtitle,
  loading,
  empty,
  emptyMessage,
  children,
}: {
  title: string;
  subtitle: string;
  loading?: boolean;
  empty?: boolean;
  emptyMessage?: string;
  children: React.ReactNode;
}) {
  return (
    <Card className="flex flex-col gap-2 px-4 py-3">
      <div>
        <h3 className="text-foreground text-sm font-medium tracking-[-0.01em]">{title}</h3>
        <p className="text-muted-foreground text-[11px]">{subtitle}</p>
      </div>
      {loading ? (
        <Skeleton className="h-[200px] w-full" />
      ) : empty ? (
        <div className="flex h-[200px] items-center justify-center">
          <p className="text-muted-foreground text-[12px]">{emptyMessage}</p>
        </div>
      ) : (
        <div className="h-[200px]">{children}</div>
      )}
    </Card>
  );
}
