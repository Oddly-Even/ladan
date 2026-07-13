import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/ui/page-header";
import { requireCan } from "@/lib/auth/authz";
import { abilityForRole } from "@/lib/auth/rbac";
import { loadFailedJobs, loadQueueHealth, loadStuckJobs } from "@/lib/queue/health";
import { loadWorkerHeartbeats } from "@/lib/queue/worker-heartbeat";
import { WorkerStatusPanel } from "../health/_components/worker-status-panel";
import { HealthCharts, type HealthWindow } from "../health/_components/health-charts";
import { SystemStatusHero } from "./_components/system-status-hero";
import { FailedJobsList } from "./_components/failed-jobs-list";
import { StuckJobsList } from "./_components/stuck-jobs-list";
import { WorkersTable } from "./_components/workers-table";
import { WindowToggle } from "./_components/window-toggle";

export const dynamic = "force-dynamic";
export const revalidate = 30;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("SystemStatus");
  return { title: t("metaTitle") };
}

export default async function SystemStatusPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireCan("read", "Health");
  const canManage = abilityForRole(user.role).can("manage", "Health");

  const [t, params, queueRows, failedJobs, stuckJobs, workers] = await Promise.all([
    getTranslations("SystemStatus"),
    searchParams,
    loadQueueHealth(),
    loadFailedJobs(),
    loadStuckJobs(),
    loadWorkerHeartbeats(),
  ]);

  const raw = Array.isArray(params.window) ? params.window[0] : params.window;
  const window: HealthWindow = raw === "7d" ? "7d" : "24h";

  return (
    <div>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={<WindowToggle value={window} />}
      />

      <p className="text-muted-foreground -mt-2 mb-8 flex items-center gap-2 text-[12px]">
        <span className="bg-success size-1.5 rounded-full" aria-hidden />
        {t("live")}
      </p>

      <div className="grid gap-8">
        <SystemStatusHero rows={queueRows.map((r) => ({ name: r.name, failed: r.failed }))} />

        <section className="grid gap-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-base font-medium tracking-[-0.01em]">{t("queues.title")}</h2>
            <span className="text-muted-foreground text-[11px]">{t("queues.now")}</span>
          </div>
          <WorkerStatusPanel />
        </section>

        <section className="grid gap-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-base font-medium tracking-[-0.01em]">{t("failedJobs.title")}</h2>
            <span className="text-muted-foreground text-[11px]">
              {t("failedJobs.count", { count: failedJobs.length })}
            </span>
          </div>
          <FailedJobsList jobs={failedJobs} canManage={canManage} />
        </section>

        <section className="grid gap-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-base font-medium tracking-[-0.01em]">{t("stuckJobs.title")}</h2>
            <span className="text-muted-foreground text-[11px]">
              {t("stuckJobs.count", { count: stuckJobs.length })}
            </span>
          </div>
          <StuckJobsList jobs={stuckJobs} canManage={canManage} />
        </section>

        <HealthCharts window={window} />

        <WorkersTable rows={workers} />
      </div>
    </div>
  );
}
