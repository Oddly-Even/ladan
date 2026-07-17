import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { Archive, BookText, Database, Loader, Waypoints } from "lucide-react";

import { Card, CardSectionHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Link } from "@/i18n/navigation";
import { requireCan } from "@/lib/auth/authz";
import { loadStorageStats } from "@/lib/storage-metrics/aggregates";
import { loadServiceHealth } from "@/lib/storage-metrics/service-health";
import { mapServicesByCollectionIds } from "@/lib/services/relations";
import { ServiceChips } from "../_components/service-refs";
import { RefreshButton } from "./_components/refresh-button";
import { OperationsPanel } from "./_components/operations-panel";

export const dynamic = "force-dynamic";
export const revalidate = 30;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Storage.page");
  return { title: t("metaTitle") };
}

// Decimal (SI) byte units with locale-aware comma decimals — matches the design's
// "38,6 GB" / "120 MB" rather than the IEC "GiB" of the machine-facing formatBytes.
const UNIT_STEPS: [number, string][] = [
  [1e12, "TB"],
  [1e9, "GB"],
  [1e6, "MB"],
  [1e3, "kB"],
];

export default async function UsagePage() {
  await requireCan("read", "Usage");

  const [t, format, stats, service] = await Promise.all([
    getTranslations("Storage"),
    getFormatter(),
    loadStorageStats(),
    loadServiceHealth(),
  ]);
  // Which services consume each space — rendered under the space name so the
  // storage cost of a service's knowledge is traceable back to it.
  const servicesByCollection = await mapServicesByCollectionIds(
    stats.perCollection.map((c) => c.collectionId),
  );

  const splitStorage = (bytes: number | null): { value: string; unit: string } => {
    if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return { value: "—", unit: "" };
    for (const [factor, unit] of UNIT_STEPS) {
      if (bytes >= factor) {
        return { value: format.number(bytes / factor, { maximumFractionDigits: 1 }), unit };
      }
    }
    return { value: format.number(bytes, { maximumFractionDigits: 0 }), unit: "B" };
  };
  const fmtStorage = (bytes: number | null): string => {
    const s = splitStorage(bytes);
    return s.unit ? `${s.value} ${s.unit}` : s.value;
  };
  const clock = (ms: number | string | Date): string =>
    format.dateTime(new Date(ms), { hour: "2-digit", minute: "2-digit" });
  const num = (v: number): string => format.number(v);

  // ── Hero: used app-data, split into the four legend buckets. The headline is
  // the sum of the buckets so the legend always adds up to the number shown. ──
  const catBytes = (c: string) => stats.categorySizes.find((x) => x.category === c)?.bytes ?? 0;
  const segContent = catBytes("content");
  const segVectors = catBytes("vectors");
  // Object-store bytes (real after the first sweep, the app's own estimate before).
  const segFiles = stats.s3Bytes ?? stats.trackedBytes;
  const segMeta = catBytes("system") + catBytes("crawl") + catBytes("files");
  const usedBytes = segContent + segVectors + segFiles + segMeta;

  const capacity = stats.growth.capacityBytes;
  const freeBytes = capacity !== null ? Math.max(0, capacity - usedBytes) : null;
  const pctUsed = capacity && capacity > 0 ? usedBytes / capacity : null;
  const heroTone =
    pctUsed === null ? null : pctUsed >= 0.9 ? "nearFull" : pctUsed >= 0.75 ? "limited" : "ample";
  const heroPillTone: StatusTone =
    heroTone === "nearFull" ? "negative" : heroTone === "limited" ? "warning" : "positive";
  const pctStr =
    pctUsed === null ? "" : format.number(pctUsed, { style: "percent", maximumFractionDigits: 0 });
  const used = splitStorage(usedBytes);
  const barBase = capacity ?? usedBytes;
  const widthPct = (b: number) => (barBase > 0 ? Math.min(100, (b / barBase) * 100) : 0);

  const segments = [
    { key: "segContent", bytes: segContent, color: "var(--chart-1)" },
    { key: "segVectors", bytes: segVectors, color: "var(--chart-6)" },
    { key: "segFiles", bytes: segFiles, color: "var(--chart-3)" },
    { key: "segMeta", bytes: segMeta, color: "var(--chart-2)" },
  ] as const;

  // ── Support-service cards ──
  const pgBusy =
    stats.health.maxConnections > 0 && stats.health.connections / stats.health.maxConnections > 0.9;
  const vectorsLabel =
    service.vectorCount >= 1e6
      ? t("services.vector.vectorsMillions", {
          count: format.number(service.vectorCount / 1e6, { maximumFractionDigits: 1 }),
        })
      : t("services.vector.vectorsExact", { count: service.vectorCount });
  const needsRebuild = service.reconcileBacklog > 0;
  const s3Measured = stats.s3ObjectCount !== null;
  const objBackend = service.s3Local ? t("services.objects.local") : t("services.objects.remote");
  const objSize = fmtStorage(stats.s3Bytes ?? stats.trackedBytes);
  const queueEmpty = service.queueWaiting === 0;

  const cards = [
    {
      key: "postgres",
      icon: Database,
      title: t("services.postgres.title"),
      meta: t("services.postgres.meta", {
        size: fmtStorage(stats.dbBytes),
        connections: num(stats.health.connections),
        wal: service.walInRecovery
          ? t("services.postgres.walReplica")
          : t("services.postgres.walOk"),
      }),
      tone: (pgBusy ? "warning" : "positive") as StatusTone,
      status: pgBusy ? t("services.status.busy") : t("services.status.inSync"),
    },
    {
      key: "vector",
      icon: Waypoints,
      title: t("services.vector.title"),
      meta: service.vectorIndexType
        ? t("services.vector.meta", {
            size: fmtStorage(segVectors),
            vectors: vectorsLabel,
            method: service.vectorIndexType,
          })
        : t("services.vector.metaNoIndex", { size: fmtStorage(segVectors), vectors: vectorsLabel }),
      tone: (needsRebuild ? "warning" : "positive") as StatusTone,
      status: needsRebuild ? t("services.status.needsRebuild") : t("services.status.inSync"),
    },
    {
      key: "objects",
      icon: Archive,
      title: t("services.objects.title"),
      meta: s3Measured
        ? t("services.objects.meta", {
            size: objSize,
            objects: num(stats.s3ObjectCount ?? 0),
            backend: objBackend,
          })
        : t("services.objects.metaPending", { size: objSize, backend: objBackend }),
      tone: (s3Measured ? "positive" : "neutral") as StatusTone,
      status: s3Measured ? t("services.status.inSync") : t("services.status.pending"),
    },
    {
      key: "queue",
      icon: Loader,
      title: t("services.queue.title"),
      meta:
        service.queueLastDrainedAt !== null
          ? t("services.queue.meta", {
              waiting: num(service.queueWaiting),
              time: clock(service.queueLastDrainedAt),
            })
          : t("services.queue.metaNoDrain", { waiting: num(service.queueWaiting) }),
      tone: (queueEmpty ? "positive" : "warning") as StatusTone,
      status: queueEmpty ? t("services.status.empty") : t("services.status.active"),
    },
  ];

  const measuredHint = stats.measuredAt
    ? t("page.measuredAt", { time: clock(stats.measuredAt) })
    : t("page.measuredPending");

  return (
    <div>
      <PageHeader
        title={t("page.title")}
        subtitle={`${t("page.subtitle")} ${measuredHint}`}
        action={<RefreshButton />}
      />

      {/* Hero: total used + segmented bar + legend */}
      <section className="mb-6">
        <Card className="p-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-foreground font-heading text-[48px] leading-none font-extrabold tracking-[-0.02em] tabular-nums">
                  {used.value}
                </span>
                <span className="text-muted-foreground text-[18px] font-semibold">{used.unit}</span>
              </div>
              <p className="text-muted-foreground mt-2.5 text-[13px]">
                {capacity !== null
                  ? t("hero.ofVolume", {
                      total: fmtStorage(capacity),
                      free: fmtStorage(freeBytes),
                    })
                  : t("hero.noVolume")}
              </p>
            </div>
            {heroTone ? (
              <StatusBadge tone={heroPillTone}>
                {t(`hero.${heroTone}`, { pct: pctStr })}
              </StatusBadge>
            ) : null}
          </div>

          <div className="bg-muted mt-4 flex h-2.5 w-full overflow-hidden rounded-full">
            {segments.map((s) => (
              <div
                key={s.key}
                style={{ width: `${widthPct(s.bytes)}%`, backgroundColor: s.color }}
              />
            ))}
          </div>

          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5">
            {segments.map((s) => (
              <span
                key={s.key}
                className="text-muted-foreground inline-flex items-center gap-1.5 text-[12px]"
              >
                <span
                  className="size-2 rounded-[3px]"
                  style={{ backgroundColor: s.color }}
                  aria-hidden
                />
                {t(`hero.${s.key}`)}
                <span className="text-foreground font-medium tabular-nums">
                  {fmtStorage(s.bytes)}
                </span>
              </span>
            ))}
          </div>
        </Card>
      </section>

      {/* Support-service health */}
      <section className="mb-6 grid gap-3 sm:grid-cols-2">
        {cards.map((c) => {
          const Icon = c.icon;
          return (
            <Card key={c.key} className="flex flex-row items-start gap-3 p-4">
              <span className="bg-muted text-muted-foreground flex size-10 shrink-0 items-center justify-center rounded-xl">
                <Icon className="size-5" strokeWidth={1.5} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-3">
                  <h3 className="text-foreground text-[15px] leading-tight font-semibold">
                    {c.title}
                  </h3>
                  <StatusBadge tone={c.tone}>{c.status}</StatusBadge>
                </div>
                <p className="text-muted-foreground mt-1.5 font-mono text-[12px]">{c.meta}</p>
              </div>
            </Card>
          );
        })}
      </section>

      {/* Space per knowledge space */}
      <section className="mb-6">
        <Card className="gap-0 overflow-hidden p-0">
          <CardSectionHeader
            icon={BookText}
            label={t("spaceTable.heading")}
            meta={t("spaceTable.meta", { count: stats.perCollection.length })}
          />
          {stats.perCollection.length === 0 ? (
            <p className="text-muted-foreground px-4 py-6 text-sm">{t("spaceTable.empty")}</p>
          ) : (
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">{t("spaceTable.colName")}</TableHead>
                  <TableHead className="w-28 text-right">{t("spaceTable.colPages")}</TableHead>
                  <TableHead className="w-28 text-right">{t("spaceTable.colIndex")}</TableHead>
                  <TableHead className="w-28 pr-4 text-right">{t("spaceTable.colTotal")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {stats.perCollection.map((c) => (
                  <TableRow key={c.collectionId}>
                    <TableCell className="py-3 pl-4 font-medium">
                      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <Link
                          href={`/collections/${c.slug}`}
                          className="text-foreground hover:text-brand hover:decoration-brand/40 truncate underline-offset-4 transition-colors hover:underline"
                        >
                          {c.name}
                        </Link>
                        <ServiceChips
                          services={servicesByCollection.get(c.collectionId) ?? []}
                          anchor="knowledge"
                          compact
                        />
                      </span>
                    </TableCell>
                    <TableCell className="py-3 text-right tabular-nums">
                      {num(c.sourceCount)}
                    </TableCell>
                    <TableCell className="py-3 text-right tabular-nums">
                      {fmtStorage(c.vectorBytes)}
                    </TableCell>
                    <TableCell className="py-3 pr-4 text-right tabular-nums">
                      {fmtStorage(c.fileBytes + c.vectorBytes)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>
      </section>

      {/* Maintenance operations */}
      <section>
        <OperationsPanel orphanCount={service.orphanCount} />
      </section>
    </div>
  );
}
