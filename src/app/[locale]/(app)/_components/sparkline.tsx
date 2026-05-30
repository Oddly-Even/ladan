"use client";

import { Area, AreaChart } from "recharts";

import { ChartContainer, type ChartConfig } from "@/components/ui/chart";

const config = {
  value: { color: "var(--chart-1)" },
} satisfies ChartConfig;

/**
 * Minimal trend sparkline for the dashboard — a single brand-tinted area with
 * no axes, grid, tooltip, or legend. Data is loaded server-side and passed in
 * as a plain number series; the component renders nothing when there is too
 * little history to draw a meaningful line.
 */
export function Sparkline({ points, ariaLabel }: { points: number[]; ariaLabel: string }) {
  if (points.length < 2) return null;
  const data = points.map((value, i) => ({ i, value }));

  return (
    <ChartContainer
      config={config}
      className="aspect-auto h-8 w-20 shrink-0"
      role="img"
      aria-label={ariaLabel}
    >
      <AreaChart data={data} margin={{ top: 2, right: 0, bottom: 2, left: 0 }}>
        <Area
          dataKey="value"
          type="monotone"
          stroke="var(--color-value)"
          fill="var(--color-value)"
          fillOpacity={0.15}
          strokeWidth={1.5}
          dot={false}
          isAnimationActive={false}
        />
      </AreaChart>
    </ChartContainer>
  );
}
