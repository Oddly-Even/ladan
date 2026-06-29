"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { ActorLabel, type ActorLabelData } from "@/components/ui/actor-label";
import { Badge } from "@/components/ui/badge";
import { DataTable, type DataTableSelection } from "@/components/ui/data-table";
import { HealthBadge } from "@/components/health-badge";
import type { SourceHealthKind } from "@/lib/health/source-health";
import type { ResourceTagRow } from "@/lib/resource-tags";
import { RunStatusPill, type RunStatus } from "@/app/[locale]/(app)/_components/run-status-pill";
import { resourceTagLabel } from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { ResourceTagEditor } from "@/app/[locale]/(app)/_components/resource-tag-editor";
import { SourceRowActions } from "./source-row-actions";
import { SourceKindBadge, type CrawlKind } from "./_components/source-kind-badge";

export type CrawlRow = {
  id: string;
  url: string;
  crawlType: CrawlKind;
  tags: ResourceTagRow[];
  healthKind: SourceHealthKind;
  healthReason: string;
  runStatus: RunStatus | null;
  runTerminationReason: string | null;
  lastFinishedAt: string | null;
  running: boolean;
  runningRunId: string | null;
  paused: boolean;
  linkedCollections: { slug: string; name: string }[];
  /** Resolved creator (from the audit log), or null when unknown. */
  createdBy: ActorLabelData | null;
  createdByIsSelf: boolean;
};

export function CrawlsTable({
  rows,
  selection,
}: {
  rows: CrawlRow[];
  selection?: DataTableSelection<CrawlRow>;
}) {
  const t = useTranslations("Sources.index");
  const tTags = useTranslations("ResourceTags");
  const tCommon = useTranslations("Common");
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
      // The source URL is the row's clickable title and the only flexible
      // column: with `table-fixed` it absorbs the space the fixed columns leave.
      // `minWidth` is its floor — once the fixed columns would crush it below
      // that, the table scrolls horizontally instead (a zero-width title can't be
      // read or clicked). `hideBelow` on the others drops them first on narrow widths.
      meta: { truncate: true, minWidth: "min-w-[16rem]" },
    },
    {
      id: "kind",
      header: t("columns.kind"),
      cell: ({ row }) => <SourceKindBadge crawlType={row.original.crawlType} />,
      // Sized to the widest real label — the "Open ePlatform" badge — so it
      // never overflows into the next column. Wider than "Webbcrawl"/"Sitemap"
      // need, but the spare pixels come from this fixed column, not the URL.
      meta: { width: "w-40" },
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
      meta: { width: "w-24", hideBelow: "md" },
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
      meta: { width: "w-36", hideBelow: "sm" },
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
      meta: { width: "w-40", hideBelow: "lg" },
    },
    {
      id: "createdBy",
      header: tCommon("createdBy"),
      cell: ({ row }) =>
        row.original.createdBy ? (
          <ActorLabel
            actor={row.original.createdBy}
            isSelf={row.original.createdByIsSelf}
            compact
          />
        ) : (
          <span className="text-muted-foreground text-[12px]">—</span>
        ),
      meta: { width: "w-44", truncate: true, hideBelow: "xl" },
    },
    {
      id: "actions",
      header: "",
      cell: ({ row }) => (
        <div className="flex items-center justify-end gap-0.5">
          <ResourceTagEditor
            compact
            target={{ kind: "crawl_source", id: row.original.id }}
            aiSuggest={{ type: "crawl_source", resourceId: row.original.id }}
            initialTags={row.original.tags
              .filter((tg) => tg.kind === "user" && tg.scope === "content")
              .map((tg) => ({ key: tg.key, label: tg.label }))}
          />
          <SourceRowActions
            sourceId={row.original.id}
            sourceUrl={row.original.url}
            paused={row.original.paused}
            runningRunId={row.original.runningRunId}
            linkedCollections={row.original.linkedCollections}
          />
        </div>
      ),
      meta: { width: "w-20", align: "right" },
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
