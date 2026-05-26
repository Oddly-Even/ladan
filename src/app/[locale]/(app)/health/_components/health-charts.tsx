"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  XAxis,
  YAxis,
} from "recharts";

import { formatDuration } from "@/lib/format";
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

type HealthWindow = "24h" | "7d";

function formatHour(value: unknown): string {
  const d = new Date(String(value));
  if (isNaN(d.getTime())) return String(value);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:00`;
}

const throughputConfig = {
  completed: { label: "Completed", color: "var(--chart-2)" },
  partial: { label: "Partial", color: "var(--chart-3)" },
  failed: { label: "Failed", color: "var(--chart-4)" },
} satisfies ChartConfig;

const durationConfig = {
  meanMs: { label: "Mean", color: "var(--chart-1)" },
  p95Ms: { label: "p95", color: "var(--chart-3)" },
} satisfies ChartConfig;

const queueConfig = {
  crawlActive: { label: "Crawl active", color: "var(--chart-1)" },
  crawlWaiting: { label: "Crawl waiting", color: "var(--chart-3)" },
  fileIngestActive: { label: "File ingest active", color: "var(--chart-5)" },
} satisfies ChartConfig;

const costConfig = {
  cost: { label: "Cost", color: "var(--chart-1)" },
} satisfies ChartConfig;

export function HealthCharts() {
  const [window, setWindow] = useState<HealthWindow>("24h");
  const [data, setData] = useState<TimeseriesData | null>(null);
  const t = useTranslations("Health.charts");
  const tWindows = useTranslations("Health.windows");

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

  const queueDepthMerged = mergeQueueDepth(data?.queueDepth ?? []);

  return (
    <div className="grid gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
        <div className="flex items-center gap-1.5">
          <span className="text-muted-foreground text-[11px]">{t("windowLabel")}:</span>
          {(["24h", "7d"] as const).map((w) => (
            <button
              key={w}
              onClick={() => setWindow(w)}
              className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                window === w
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {tWindows(w)}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <ChartCard
          title={t("throughput.title")}
          subtitle={t("throughput.subtitle")}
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
          loading={loading}
          empty={!queueDepthMerged.length}
          emptyMessage={t("queueDepth.noHistory")}
        >
          <ChartContainer config={queueConfig} className="h-full w-full">
            <AreaChart data={queueDepthMerged} accessibilityLayer>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="hour" tickFormatter={formatHour} tick={{ fontSize: 10 }} />
              <YAxis tick={{ fontSize: 10 }} width={30} />
              <ChartTooltip content={<ChartTooltipContent labelFormatter={formatHour} />} />
              <ChartLegend content={<ChartLegendContent />} />
              <Area
                dataKey="crawlActive"
                type="monotone"
                fill="var(--color-crawlActive)"
                stroke="var(--color-crawlActive)"
                fillOpacity={0.3}
              />
              <Area
                dataKey="crawlWaiting"
                type="monotone"
                fill="var(--color-crawlWaiting)"
                stroke="var(--color-crawlWaiting)"
                fillOpacity={0.15}
              />
              <Area
                dataKey="fileIngestActive"
                type="monotone"
                fill="var(--color-fileIngestActive)"
                stroke="var(--color-fileIngestActive)"
                fillOpacity={0.2}
              />
            </AreaChart>
          </ChartContainer>
        </ChartCard>

        <ChartCard
          title={t("embedCost.title")}
          subtitle={t("embedCost.subtitle")}
          loading={loading}
          empty={!data?.embedCost.length}
          emptyMessage={t("noData")}
        >
          <ChartContainer config={costConfig} className="h-full w-full">
            <BarChart data={data?.embedCost} accessibilityLayer>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="hour" tickFormatter={formatHour} tick={{ fontSize: 10 }} />
              <YAxis tick={{ fontSize: 10 }} width={40} />
              <ChartTooltip content={<ChartTooltipContent labelFormatter={formatHour} />} />
              <Bar dataKey="cost" fill="var(--color-cost)" radius={[2, 2, 0, 0]} />
            </BarChart>
          </ChartContainer>
        </ChartCard>
      </div>
    </div>
  );
}

type MergedQueuePoint = {
  hour: string;
  crawlActive: number;
  crawlWaiting: number;
  fileIngestActive: number;
};

function mergeQueueDepth(points: QueueDepthPoint[]): MergedQueuePoint[] {
  const byHour = new Map<string, MergedQueuePoint>();
  for (const p of points) {
    let entry = byHour.get(p.hour);
    if (!entry) {
      entry = { hour: p.hour, crawlActive: 0, crawlWaiting: 0, fileIngestActive: 0 };
      byHour.set(p.hour, entry);
    }
    if (p.queueName === "crawl") {
      entry.crawlActive = p.avgActive;
      entry.crawlWaiting = p.avgWaiting;
    } else {
      entry.fileIngestActive = p.avgActive;
    }
  }
  return Array.from(byHour.values()).sort((a, b) => a.hour.localeCompare(b.hour));
}
