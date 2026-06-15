"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { DataTable, type DataTableSelection } from "@/components/ui/data-table";
import { HealthBadge } from "@/components/health-badge";
import { formatCost } from "@/lib/format";
import type { SourceHealthKind } from "@/lib/health/source-health";
import type { ResourceTagRow } from "@/lib/resource-tags";
import { RunStatusPill, type RunStatus } from "@/app/[locale]/(app)/_components/run-status-pill";
import { resourceTagLabel } from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { SourceRowActions } from "./source-row-actions";
import { SourceKindBadge, type CrawlKind } from "./_components/source-kind-badge";

export type CrawlRow = {
  id: string;
  url: string;
  crawlType: CrawlKind;
  tags: ResourceTagRow[];
  cadenceMinutes: number;
  autoRefresh: boolean;
  healthKind: SourceHealthKind;
  healthReason: string;
  runStatus: RunStatus | null;
  runTerminationReason: string | null;
  lastFinishedAt: string | null;
  running: boolean;
  runningRunId: string | null;
  embedCost30d: number;
  embedCostCurrency: string | null;
  collectionCount: number;
  paused: boolean;
  linkedCollections: { slug: string; name: string }[];
};

/**
 * Normalize an interval-in-minutes to a compact human-readable form.
 * Hours is the largest natural unit for refresh cadence — operators set
 * "24 h" much more often than "1 day". Falls back to a hybrid for
 * non-whole-hour values (e.g. 90 → "1 h 30 min").
 */
function formatCadence(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder === 0 ? `${hours} h` : `${hours} h ${remainder} min`;
}

export function CrawlsTable({
  rows,
  selection,
}: {
  rows: CrawlRow[];
  selection?: DataTableSelection<CrawlRow>;
}) {
  const t = useTranslations("Sources.index");
  const tTags = useTranslations("ResourceTags");
  const format = useFormatter();
  const now = useNow();

  const columns: ColumnDef<CrawlRow>[] = [
    {
      id: "url",
      header: t("columns.url"),
      cell: ({ row }) => (
        <div className="grid min-w-0 gap-1">
          <Link
            href={`/crawls/${row.original.id}`}
            title={row.original.url}
            className="text-foreground hover:text-brand block truncate font-mono text-[12px] underline-offset-4 hover:underline"
          >
            {row.original.url}
          </Link>
          {row.original.tags.length > 0 ? (
            <span className="flex min-w-0 flex-wrap items-center gap-1">
              {row.original.tags.map((tag) => (
                <Badge
                  key={tag.id}
                  variant="outline"
                  className="border-tag/25 bg-tag-muted text-tag h-4 px-1.5 font-mono text-[10px] font-medium"
                >
                  {resourceTagLabel(tag, tTags)}
                </Badge>
              ))}
            </span>
          ) : null}
        </div>
      ),
      meta: { truncate: true },
    },
    {
      id: "kind",
      header: t("columns.kind"),
      cell: ({ row }) => <SourceKindBadge crawlType={row.original.crawlType} />,
      // Fixed columns are sized to their widest real content (badge "Sitemap",
      // "aldrig körd", "för 18 timmar sedan") — every spare pixel here is taken
      // from the only flexible column, the URL.
      meta: { width: "w-24" },
    },
    {
      id: "cadence",
      header: t("columns.cadence"),
      cell: ({ row }) => (
        <span className="font-mono text-[12px]">
          {row.original.autoRefresh
            ? formatCadence(row.original.cadenceMinutes)
            : t("manualCadence")}
        </span>
      ),
      meta: { width: "w-28" },
    },
    {
      id: "health",
      header: t("columns.health"),
      cell: ({ row }) =>
        row.original.healthKind === "ok" ? (
          <span className="text-muted-foreground text-[12px]">{t("ok")}</span>
        ) : (
          <HealthBadge kind={row.original.healthKind} reason={row.original.healthReason} />
        ),
      meta: { width: "w-24" },
    },
    {
      id: "lastStatus",
      header: t("columns.lastStatus"),
      // A `stuck` source has an orphaned `running` run (worker died mid-crawl).
      // Showing its raw "running" status next to the "stuck" health badge reads
      // as a contradiction, so surface it as stalled instead.
      cell: ({ row }) =>
        row.original.healthKind === "stuck" ? (
          <Badge variant="outline" className="text-muted-foreground">
            {t("statusStalled")}
          </Badge>
        ) : row.original.runStatus ? (
          <RunStatusPill
            status={row.original.runStatus}
            terminationReason={row.original.runTerminationReason}
          />
        ) : (
          <span className="text-muted-foreground text-[12px]">—</span>
        ),
      meta: { width: "w-36" },
    },
    {
      id: "lastRun",
      header: t("columns.lastRun"),
      cell: ({ row }) => (
        <span className="text-muted-foreground text-[12px]">
          {row.original.lastFinishedAt
            ? format.relativeTime(new Date(row.original.lastFinishedAt), now)
            : row.original.running
              ? t("runInFlight")
              : "—"}
        </span>
      ),
      meta: { width: "w-40" },
    },
    {
      id: "cost30d",
      header: t("columns.cost30d"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">
          {row.original.embedCostCurrency
            ? formatCost(row.original.embedCost30d, row.original.embedCostCurrency, format)
            : "—"}
        </span>
      ),
      meta: { width: "w-36" },
    },
    {
      id: "collections",
      header: t("columns.collections"),
      cell: ({ row }) =>
        row.original.collectionCount === 0 ? (
          <span className="text-warning text-[12px]">{t("noCollections")}</span>
        ) : (
          <span className="text-muted-foreground text-[12px]">
            {format.number(row.original.collectionCount)}
          </span>
        ),
      meta: { width: "w-40" },
    },
    {
      id: "actions",
      header: "",
      cell: ({ row }) => (
        <SourceRowActions
          sourceId={row.original.id}
          sourceUrl={row.original.url}
          paused={row.original.paused}
          runningRunId={row.original.runningRunId}
          linkedCollections={row.original.linkedCollections}
        />
      ),
      meta: { width: "w-12", align: "right" },
    },
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      selection={selection}
      aria-label={t("title")}
    />
  );
}
