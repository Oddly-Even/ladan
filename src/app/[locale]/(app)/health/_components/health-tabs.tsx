"use client";

import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const WorkerStatusPanel = dynamic(
  () => import("./worker-status-panel").then((m) => ({ default: m.WorkerStatusPanel })),
  { ssr: false },
);

const HealthCharts = dynamic(
  () => import("./health-charts").then((m) => ({ default: m.HealthCharts })),
  { ssr: false },
);

export function HealthTabs({
  overview,
  index,
}: {
  overview: React.ReactNode;
  index: React.ReactNode;
}) {
  const t = useTranslations("Health.tabs");

  return (
    <Tabs defaultValue="overview">
      <TabsList variant="line">
        <TabsTrigger value="overview">{t("crawl")}</TabsTrigger>
        <TabsTrigger value="index">{t("index")}</TabsTrigger>
        <TabsTrigger value="workers">{t("workers")}</TabsTrigger>
      </TabsList>

      <TabsContent value="overview">{overview}</TabsContent>

      <TabsContent value="index">{index}</TabsContent>

      <TabsContent value="workers">
        <div className="grid gap-6 pt-1">
          <section className="grid gap-3">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-base font-medium tracking-[-0.01em]">{t("queueStatusTitle")}</h2>
              <span className="text-muted-foreground text-[11px]">{t("queueStatusHint")}</span>
            </div>
            <WorkerStatusPanel />
          </section>

          <section>
            <HealthCharts />
          </section>
        </div>
      </TabsContent>
    </Tabs>
  );
}
