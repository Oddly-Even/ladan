import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import {
  Activity,
  AlertTriangle,
  Boxes,
  Database,
  FileText,
  Gauge,
  HardDrive,
  Layers,
  Plug,
  Sigma,
} from "lucide-react";

import { cn } from "@/lib/utils";

import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { authorize, requireCan } from "@/lib/auth/authz";
import { loadStorageStats } from "@/lib/storage-metrics/aggregates";
import { listCapStatuses } from "@/lib/usage/cost-caps";
import { totalUsageCostSummary } from "@/lib/usage/summary";
import { formatBytes } from "@/lib/format";
import { CostSection } from "./_components/cost-section";

export const dynamic = "force-dynamic";
export const revalidate = 30;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Storage.page");
  return { title: t("metaTitle") };
}

export default async function UsagePage() {
  await requireCan("read", "Usage");

  const [t, format, stats, auth, caps, costSummary] = await Promise.all([
    getTranslations("Storage"),
    getFormatter(),
    loadStorageStats(),
    authorize(),
    listCapStatuses(),
    totalUsageCostSummary(),
  ]);
  const canManageUsage = auth.ability.can("manage", "Usage");

  const num = (v: number) => format.number(v);
  const pct = (v: number | null) =>
    v === null ? "—" : format.number(v, { style: "percent", maximumFractionDigits: 1 });
  const measuredHint = stats.measuredAt
    ? t("measuredAt", { time: format.relativeTime(new Date(stats.measuredAt)) })
    : t("s3Pending");

  const { growth, health } = stats;
  // Warn early: amber past 75% of disk or under 30 days to full, red past 90%.
  const capacityTone =
    growth.pctUsed === null
      ? "ok"
      : growth.pctUsed >= 0.9 || (growth.daysToFull !== null && growth.daysToFull < 14)
        ? "danger"
        : growth.pctUsed >= 0.75 || (growth.daysToFull !== null && growth.daysToFull < 30)
          ? "warn"
          : "ok";
  // Width % of one stacked-bar segment relative to total disk capacity.
  const segWidth = (v: number | null): string =>
    growth.capacityBytes && v ? Math.min(100, (v / growth.capacityBytes) * 100).toFixed(1) : "0";

  return (
    <div>
      <PageHeader title={t("page.title")} subtitle={t("page.subtitle")} />

      <section className="mb-8">
        <CostSection caps={caps} summary={costSummary} canManage={canManageUsage} />
      </section>

      <section className="mb-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <KpiTile
          icon={<Database className="size-4" strokeWidth={1.5} />}
          label={t("kpi.dbSize")}
          value={formatBytes(stats.dbBytes)}
        />
        <KpiTile
          icon={<HardDrive className="size-4" strokeWidth={1.5} />}
          label={t("kpi.s3Size")}
          value={formatBytes(stats.s3Bytes)}
          hint={measuredHint}
        />
        <KpiTile
          icon={<Boxes className="size-4" strokeWidth={1.5} />}
          label={t("kpi.objectCount")}
          value={stats.s3ObjectCount === null ? "—" : num(stats.s3ObjectCount)}
          hint={measuredHint}
        />
        <KpiTile
          icon={<FileText className="size-4" strokeWidth={1.5} />}
          label={t("kpi.files")}
          value={num(stats.fileCount)}
          hint={t("kpi.trackedBytes", { bytes: formatBytes(stats.trackedBytes) })}
        />
        <KpiTile
          icon={<Layers className="size-4" strokeWidth={1.5} />}
          label={t("kpi.chunks")}
          value={num(stats.chunkCount)}
        />
        <KpiTile
          icon={<Sigma className="size-4" strokeWidth={1.5} />}
          label={t("kpi.embeddingCacheRows")}
          value={num(stats.embeddingCacheRows)}
        />
      </section>

      <section className="mb-8 grid gap-6 lg:grid-cols-2">
        <Card className="grid content-start gap-3 p-4">
          <SectionHeading icon={<Gauge className="size-4" strokeWidth={1.5} />}>
            {t("capacity.heading")}
          </SectionHeading>
          {growth.capacityBytes === null ? (
            <p className="text-muted-foreground text-sm">{t("capacity.unset")}</p>
          ) : (
            <div className="grid gap-2">
              <div className="flex items-baseline justify-between">
                <span className="text-foreground text-[22px] font-semibold tabular-nums">
                  {pct(growth.pctUsed)}
                </span>
                <span className="text-muted-foreground text-[12px] tabular-nums">
                  {t("capacity.ofTotal", {
                    used: formatBytes(growth.usedBytes ?? 0),
                    total: formatBytes(growth.capacityBytes),
                  })}
                </span>
              </div>
              {/* Stacked: app data (Postgres + objects) · system baseline · free. */}
              <div className="bg-muted flex h-2 overflow-hidden rounded-full">
                <div
                  className="bg-brand h-full"
                  style={{ width: `${segWidth(growth.appDataBytes)}%` }}
                />
                <div
                  className="bg-muted-foreground/40 h-full"
                  style={{ width: `${segWidth(growth.systemBytes)}%` }}
                />
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
                <Legend
                  dotClass="bg-brand"
                  label={t("capacity.appData")}
                  value={formatBytes(growth.appDataBytes ?? 0)}
                />
                <Legend
                  dotClass="bg-muted-foreground/40"
                  label={t("capacity.system")}
                  value={formatBytes(growth.systemBytes ?? 0)}
                />
                <Legend
                  dotClass="bg-muted"
                  label={t("capacity.free")}
                  value={formatBytes(growth.freeBytes ?? 0)}
                />
              </div>
              {capacityTone !== "ok" ? (
                <div
                  className={cn(
                    "flex items-center gap-1.5 text-[12px]",
                    capacityTone === "danger" ? "text-destructive" : "text-warning",
                  )}
                >
                  <AlertTriangle className="size-3.5" strokeWidth={1.75} />
                  {growth.daysToFull !== null
                    ? t("capacity.daysToFull", { days: Math.round(growth.daysToFull) })
                    : t("capacity.nearFull")}
                </div>
              ) : null}
            </div>
          )}
          <div className="text-muted-foreground border-t pt-2 text-[12px]">
            {growth.bytesPerDay === null
              ? t("capacity.growthUnknown")
              : t("capacity.growthPerDay", { bytes: formatBytes(growth.bytesPerDay) })}
          </div>
        </Card>

        <Card className="grid content-start gap-3 p-4">
          <SectionHeading icon={<Activity className="size-4" strokeWidth={1.5} />}>
            {t("health.heading")}
          </SectionHeading>
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-[13px]">
            <HealthStat label={t("health.heapCacheHit")} value={pct(health.heapHitRatio)} />
            <HealthStat label={t("health.indexCacheHit")} value={pct(health.indexHitRatio)} />
            <HealthStat
              label={t("health.connections")}
              value={`${num(health.connections)} / ${num(health.maxConnections)}`}
              icon={<Plug className="size-3.5" strokeWidth={1.5} />}
            />
            <HealthStat label={t("health.deadTuples")} value={num(health.deadTuples)} />
          </div>
          {health.topIndexes.length > 0 ? (
            <div className="border-t pt-2">
              <div className="text-muted-foreground mb-1 text-[11px] tracking-wide uppercase">
                {t("health.topIndexes")}
              </div>
              <div className="grid gap-1">
                {health.topIndexes.slice(0, 6).map((ix) => (
                  <div
                    key={ix.index}
                    className="flex items-center justify-between gap-2 text-[12px]"
                  >
                    <span className="text-foreground min-w-0 flex-1 truncate font-mono">
                      {ix.index}
                    </span>
                    {ix.scans === 0 ? (
                      <span className="text-warning shrink-0">{t("health.unused")}</span>
                    ) : (
                      <span className="text-muted-foreground shrink-0 tabular-nums">
                        {t("health.scans", { count: ix.scans })}
                      </span>
                    )}
                    <span className="text-muted-foreground shrink-0 tabular-nums">
                      {formatBytes(ix.bytes)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </Card>
      </section>

      <section className="mb-8 grid gap-6 lg:grid-cols-2">
        <Card className="overflow-hidden">
          <div className="text-muted-foreground border-b px-4 py-2 text-[11px] tracking-wide uppercase">
            {t("byType.heading")}
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">{t("byType.colType")}</TableHead>
                <TableHead className="pr-4 text-right">{t("byType.colSize")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {stats.categorySizes.map((row) => (
                <TableRow key={row.category}>
                  <TableCell className="py-2 pl-4">{t(`categories.${row.category}`)}</TableCell>
                  <TableCell className="py-2 pr-4 text-right tabular-nums">
                    {formatBytes(row.bytes)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>

        <Card className="overflow-hidden">
          <div className="text-muted-foreground border-b px-4 py-2 text-[11px] tracking-wide uppercase">
            {t("collections.heading")}
          </div>
          {stats.perCollection.length === 0 ? (
            <p className="text-muted-foreground px-4 py-6 text-sm">{t("collections.empty")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">{t("collections.colName")}</TableHead>
                  <TableHead className="text-right">{t("collections.colFiles")}</TableHead>
                  <TableHead className="text-right">{t("collections.colSources")}</TableHead>
                  <TableHead className="text-right">{t("collections.colVectors")}</TableHead>
                  <TableHead className="pr-4 text-right">{t("collections.colBytes")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {stats.perCollection.map((c) => (
                  <TableRow key={c.collectionId}>
                    <TableCell className="py-2 pl-4">{c.name}</TableCell>
                    <TableCell className="py-2 text-right tabular-nums">
                      {num(c.fileCount)}
                    </TableCell>
                    <TableCell className="py-2 text-right tabular-nums">
                      {num(c.sourceCount)}
                    </TableCell>
                    <TableCell className="py-2 text-right tabular-nums">
                      {formatBytes(c.vectorBytes)}
                    </TableCell>
                    <TableCell className="py-2 pr-4 text-right tabular-nums">
                      {formatBytes(c.fileBytes)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>
      </section>
    </div>
  );
}

function Legend({ dotClass, label, value }: { dotClass: string; label: string; value: string }) {
  return (
    <span className="text-muted-foreground inline-flex items-center gap-1.5">
      <span className={cn("size-2 rounded-[2px]", dotClass)} />
      {label}
      <span className="text-foreground tabular-nums">{value}</span>
    </span>
  );
}

function SectionHeading({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="text-foreground flex items-center gap-1.5 text-[13px] font-medium">
      <span className="text-muted-foreground">{icon}</span>
      {children}
    </div>
  );
}

function HealthStat({
  label,
  value,
  icon,
}: {
  label: string;
  value: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="grid gap-0.5">
      <span className="text-muted-foreground flex items-center gap-1 text-[11px] tracking-wide uppercase">
        {icon}
        {label}
      </span>
      <span className="text-foreground text-[15px] font-semibold tabular-nums">{value}</span>
    </div>
  );
}

function KpiTile({
  icon,
  label,
  value,
  hint,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <Card className="grid gap-1 px-4 py-3">
      <div className="text-muted-foreground flex items-center gap-1.5 text-[11px] tracking-wide uppercase">
        {icon}
        <span>{label}</span>
      </div>
      <div className="text-foreground text-[20px] leading-7 font-semibold tracking-[-0.015em]">
        {value}
      </div>
      {hint ? <div className="text-muted-foreground text-[11px]">{hint}</div> : null}
    </Card>
  );
}
