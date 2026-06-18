"use client";

import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Area, AreaChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";

import { formatCost, formatDuration } from "@/lib/format";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { ChartCard } from "./chart-card";

const POLL_INTERVAL_MS = 60_000;

type ThroughputPoint = {
  hour: string;
  completed: number;
  partial: number;
  failed: number;
};

type DurationPoint = {
  hour: string;
  meanMs: number | null;
  p95Ms: number | null;
};

type QueueDepthPoint = {
  hour: string;
  queueName: string;
  avgActive: number;
  avgWaiting: number;
  maxActive: number;
  avgUtilization: number;
};

type EmbedCostPoint = {
  hour: string;
  cost: number;
  currency: string | null;
};

type TimeseriesData = {
  throughput: ThroughputPoint[];
  duration: DurationPoint[];
  queueDepth: QueueDepthPoint[];
  embedCost: EmbedCostPoint[];
};

export type HealthWindow = "24h" | "7d";

function formatHour(value: unknown): string {
  const d = new Date(String(value));
  if (isNaN(d.getTime())) return String(value);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:00`;
}

/** Charts read the window selected on the page header (?window=…). */
export function HealthCharts({ window }: { window: HealthWindow }) {
  const [data, setData] = useState<TimeseriesData | null>(null);
  const t = useTranslations("Health.charts");
  const tSeries = useTranslations("Health.charts.series");
  const tWindows = useTranslations("Health.windows");
  const format = useFormatter();

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const res = await fetch(`/api/health/timeseries?window=${window}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`${res.status}`);
        const payload = (await res.json()) as TimeseriesData;
        if (alive) setData(payload);
      } catch {
        // silently retry on next interval
      }
    };
    tick();
    const id = setInterval(tick, POLL_INTERVAL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [window]);

  const loading = data === null;
  const queueDepth = mergeQueueDepth(data?.queueDepth ?? []);

  const throughputConfig = {
    completed: { label: tSeries("completed"), color: "var(--chart-2)" },
    partial: { label: tSeries("partial"), color: "var(--chart-3)" },
    failed: { label: tSeries("failed"), color: "var(--chart-4)" },
  } satisfies ChartConfig;
  const durationConfig = {
    meanMs: { label: tSeries("mean"), color: "var(--chart-1)" },
    p95Ms: { label: tSeries("p95"), color: "var(--chart-3)" },
  } satisfies ChartConfig;
  const queueConfig = {
    active: { label: tSeries("active"), color: "var(--chart-1)" },
    waiting: { label: tSeries("waiting"), color: "var(--chart-3)" },
  } satisfies ChartConfig;
  const costConfig = {
    cost: { label: tSeries("cost"), color: "var(--chart-1)" },
  } satisfies ChartConfig;

  // --- per-card header stats (computed from the loaded series) ---------------
  const okTotal = sum(data?.throughput.map((p) => p.completed));
  const failTotal = sum(data?.throughput.map((p) => p.failed));
  const meanMs = avg((data?.duration ?? []).map((p) => p.meanMs).filter(isNum));
  const p95Ms = max((data?.duration ?? []).map((p) => p.p95Ms).filter(isNum));
  const latestDepth = queueDepth.at(-1);
  const costTotal = sum(data?.embedCost.map((p) => p.cost));
  const costCurrency = data?.embedCost.find((p) => p.currency)?.currency ?? null;

  return (
    <div className="grid gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
        <span className="text-muted-foreground text-[11px]">{tWindows(window)}</span>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <ChartCard
          title={t("throughput.title")}
          subtitle={t("throughput.subtitle")}
          stat={data ? t("throughput.stat", { ok: okTotal, fel: failTotal }) : undefined}
          loading={loading}
          empty={!data?.throughput.length}
          emptyMessage={t("noData")}
        >
          <ChartContainer config={throughputConfig} className="h-full w-full">
            <AreaChart data={data?.throughput} accessibilityLayer>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="hour" tickFormatter={formatHour} tick={{ fontSize: 10 }} />
              <YAxis allowDecimals={false} tick={{ fontSize: 10 }} width={30} />
              <ChartTooltip content={<ChartTooltipContent labelFormatter={formatHour} />} />
              <ChartLegend content={<ChartLegendContent />} />
              <Area
                dataKey="completed"
                type="monotone"
                fill="var(--color-completed)"
                stroke="var(--color-completed)"
                fillOpacity={0.3}
                stackId="a"
              />
              <Area
                dataKey="partial"
                type="monotone"
                fill="var(--color-partial)"
                stroke="var(--color-partial)"
                fillOpacity={0.3}
                stackId="a"
              />
              <Area
                dataKey="failed"
                type="monotone"
                fill="var(--color-failed)"
                stroke="var(--color-failed)"
                fillOpacity={0.3}
                stackId="a"
              />
            </AreaChart>
          </ChartContainer>
        </ChartCard>

        <ChartCard
          title={t("duration.title")}
          subtitle={t("duration.subtitle")}
          stat={
            data && meanMs !== null
              ? t("duration.stat", {
                  mean: formatDuration(meanMs),
                  p95: formatDuration(p95Ms),
                })
              : undefined
          }
          loading={loading}
          empty={!data?.duration.length}
          emptyMessage={t("noData")}
        >
          <ChartContainer config={durationConfig} className="h-full w-full">
            <LineChart data={data?.duration} accessibilityLayer>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="hour" tickFormatter={formatHour} tick={{ fontSize: 10 }} />
              <YAxis
                tickFormatter={(v: number) => formatDuration(v)}
                tick={{ fontSize: 10 }}
                width={50}
              />
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    labelFormatter={formatHour}
                    formatter={(value) => formatDuration(value as number)}
                  />
                }
              />
              <ChartLegend content={<ChartLegendContent />} />
              <Line
                dataKey="meanMs"
                type="monotone"
                stroke="var(--color-meanMs)"
                strokeWidth={2}
                dot={false}
              />
              <Line
                dataKey="p95Ms"
                type="monotone"
                stroke="var(--color-p95Ms)"
                strokeWidth={2}
                strokeDasharray="4 2"
                dot={false}
              />
            </LineChart>
          </ChartContainer>
        </ChartCard>

        <ChartCard
          title={t("queueDepth.title")}
          subtitle={t("queueDepth.subtitle")}
          stat={
            data && latestDepth
              ? t("queueDepth.stat", {
                  active: latestDepth.active,
                  waiting: latestDepth.waiting,
                })
              : undefined
          }
          loading={loading}
          empty={!queueDepth.length}
          emptyMessage={t("queueDepth.noHistory")}
        >
          <ChartContainer config={queueConfig} className="h-full w-full">
            <AreaChart data={queueDepth} accessibilityLayer>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="hour" tickFormatter={formatHour} tick={{ fontSize: 10 }} />
              <YAxis tick={{ fontSize: 10 }} width={30} />
              <ChartTooltip content={<ChartTooltipContent labelFormatter={formatHour} />} />
              <ChartLegend content={<ChartLegendContent />} />
              <Area
                dataKey="active"
                type="monotone"
                fill="var(--color-active)"
                stroke="var(--color-active)"
                fillOpacity={0.25}
              />
              <Area
                dataKey="waiting"
                type="monotone"
                fill="var(--color-waiting)"
                stroke="var(--color-waiting)"
                fillOpacity={0.15}
              />
            </AreaChart>
          </ChartContainer>
        </ChartCard>

        <ChartCard
          title={t("embedCost.title")}
          subtitle={t("embedCost.subtitle")}
          stat={
            data
              ? t("embedCost.stat", {
                  total: costCurrency
                    ? formatCost(costTotal, costCurrency, format)
                    : format.number(costTotal, { maximumFractionDigits: 2 }),
                })
              : undefined
          }
          loading={loading}
          empty={!data?.embedCost.length}
          emptyMessage={t("noData")}
        >
          <ChartContainer config={costConfig} className="h-full w-full">
            <LineChart data={data?.embedCost} accessibilityLayer>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="hour" tickFormatter={formatHour} tick={{ fontSize: 10 }} />
              <YAxis tick={{ fontSize: 10 }} width={40} />
              <ChartTooltip content={<ChartTooltipContent labelFormatter={formatHour} />} />
              <ChartLegend content={<ChartLegendContent />} />
              <Line
                dataKey="cost"
                type="monotone"
                stroke="var(--color-cost)"
                strokeWidth={2}
                strokeDasharray="4 3"
                dot={false}
              />
            </LineChart>
          </ChartContainer>
        </ChartCard>
      </div>
    </div>
  );
}

type MergedQueuePoint = { hour: string; active: number; waiting: number };

/** Sum active + waiting across every queue per hour into two series. */
function mergeQueueDepth(points: QueueDepthPoint[]): MergedQueuePoint[] {
  const byHour = new Map<string, MergedQueuePoint>();
  for (const p of points) {
    let entry = byHour.get(p.hour);
    if (!entry) {
      entry = { hour: p.hour, active: 0, waiting: 0 };
      byHour.set(p.hour, entry);
    }
    entry.active += p.avgActive;
    entry.waiting += p.avgWaiting;
  }
  return Array.from(byHour.values()).sort((a, b) => a.hour.localeCompare(b.hour));
}

const isNum = (v: number | null): v is number => v !== null;
const sum = (xs: number[] | undefined): number => (xs ?? []).reduce((a, b) => a + b, 0);
const max = (xs: number[]): number => (xs.length ? Math.max(...xs) : 0);
const avg = (xs: number[]): number | null => (xs.length ? sum(xs) / xs.length : null);
