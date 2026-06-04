import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { Boxes, Database, FileText, HardDrive, Layers, Sigma } from "lucide-react";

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
import { requireCan } from "@/lib/auth/authz";
import { loadStorageStats } from "@/lib/storage-metrics/aggregates";
import { formatBytes } from "@/lib/format";

export const dynamic = "force-dynamic";
export const revalidate = 30;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Storage.page");
  return { title: t("metaTitle") };
}

// Surface only the meaningfully-sized tables — past ~20 rows it's noise. The
// heavy consumers (embedding_cache, chunk, ce_* vector tables) always sort top.
const TOP_TABLES = 20;

export default async function UsagePage() {
  await requireCan("read", "Usage");

  const [t, format, stats] = await Promise.all([
    getTranslations("Storage"),
    getFormatter(),
    loadStorageStats(),
  ]);

  const num = (v: number) => format.number(v);
  const measuredHint = stats.measuredAt
    ? t("measuredAt", { time: format.relativeTime(new Date(stats.measuredAt)) })
    : t("s3Pending");

  return (
    <div>
      <PageHeader title={t("page.title")} subtitle={t("page.subtitle")} />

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
        <Card className="overflow-hidden">
          <div className="text-muted-foreground border-b px-4 py-2 text-[11px] tracking-wide uppercase">
            {t("tables.heading")}
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">{t("tables.colTable")}</TableHead>
                <TableHead className="pr-4 text-right">{t("tables.colSize")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {stats.tableSizes.slice(0, TOP_TABLES).map((row) => (
                <TableRow key={row.table}>
                  <TableCell className="py-2 pl-4 font-mono text-xs">{row.table}</TableCell>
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
