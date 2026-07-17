"use client";

import { FileUp, Globe, NotebookPen, Table2, Webhook } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { DataTable, type DataTableSelection } from "@/components/ui/data-table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SourceClassificationChip } from "@/components/sources/source-classification";
import { type ActorLabelData } from "@/components/ui/actor-label";
import { CreatedByCell } from "@/components/ui/created-by";
import { NextRunCell } from "@/app/[locale]/(app)/_components/next-run-cell";
import { ResourceTagEditor } from "@/app/[locale]/(app)/_components/resource-tag-editor";
import { RunStatusPill } from "@/app/[locale]/(app)/_components/run-status-pill";
import type { AuthorityTier } from "@/lib/authority/tiers";
import type { SensitivityLevel } from "@/lib/confidentiality/levels";
import type { NextRunInfo } from "@/lib/health/source-overview-types";
import type { ServiceRef } from "@/lib/services/relations";
import { ServiceChips } from "@/app/[locale]/(app)/_components/service-refs";
import { SourceOverviewRowActions } from "./source-overview-row-actions";

export type SourceRow = {
  id: string;
  name: string;
  slug: string;
  kind: "web" | "manual_upload" | "push" | "dataset" | "curated";
  authorityTier: AuthorityTier;
  sensitivity: SensitivityLevel;
  collectionSlug: string;
  collectionName: string;
  crawlSourceId: string | null;
  documentCount: number;
  /**
   * Dataset rows count tabular files + rows instead of documents (their
   * content is `uploaded_file` rows, never `source_document`). Null for
   * every other kind.
   */
  tabularFileCount: number | null;
  tabularRowCount: number | null;
  failedDocumentCount: number;
  /** Documents mid-ingest (pending/indexing) — lights the "Indexerar" state for push/upload rows. */
  indexingDocumentCount: number;
  /** In-flight crawl run for web rows (≤1 active per source), null when idle. */
  runStatus: "queued" | "running" | null;
  runId: string | null;
  runPagesCount: number | null;
  runPagesTotal: number | null;
  /** Paused flag on the schedulable entity (crawl_source for web, data_source otherwise). */
  paused: boolean;
  /** Schedule signal from the health overview; null for manual-upload rows. */
  nextRun: NextRunInfo | null;
  /** Källhälsa signal folded in from the health overview (plus failed docs). */
  attention: boolean;
  healthReason: string | null;
  createdAt: string;
  /** Resolved creator (from the audit log), or null when unknown. */
  createdBy: ActorLabelData | null;
  createdByIsSelf: boolean;
  tags: { key: string; label: string }[];
  /** Services whose knowledge includes this source's collection. */
  services: ServiceRef[];
};

function hrefFor(source: SourceRow): string {
  if (source.kind === "web" && source.crawlSourceId) return `/crawls/${source.crawlSourceId}`;
  if (source.kind === "curated") return `/sources/curated/${source.id}`;
  if (source.kind === "push") return `/sources/push/${source.id}`;
  if (source.kind === "dataset") return `/sources/dataset/${source.id}`;
  // Uploads are files inside their kunskapsyta — land on its source catalog tab.
  return `/collections/${source.collectionSlug}?tab=crawls`;
}

function KindBadge({ kind, label }: { kind: SourceRow["kind"]; label: string }) {
  const Icon =
    kind === "web"
      ? Globe
      : kind === "push"
        ? Webhook
        : kind === "dataset"
          ? Table2
          : kind === "curated"
            ? NotebookPen
            : FileUp;
  // Icon-only — the kind word ("Webb"/"Kurerad") moves into the tooltip so the
  // column stays narrow; `aria-label` keeps it announced.
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Badge variant="secondary" aria-label={label} className="px-1.5">
            <Icon className="size-3.5" strokeWidth={1.75} />
          </Badge>
        }
      />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function SourcesTable({
  rows,
  selection,
}: {
  rows: SourceRow[];
  selection?: DataTableSelection<SourceRow>;
}) {
  const t = useTranslations("Sources.overview");
  const tClassification = useTranslations("Classification");
  const format = useFormatter();

  const columns: ColumnDef<SourceRow>[] = [
    {
      id: "source",
      header: t("columns.source"),
      cell: ({ row }) => {
        const source = row.original;
        return (
          <div className="grid min-w-0 gap-1">
            <Link
              href={hrefFor(source)}
              title={source.name}
              className="text-foreground hover:text-brand truncate text-sm font-medium underline-offset-4 hover:underline"
            >
              {source.name}
            </Link>
            <span className="text-muted-foreground truncate font-mono text-[11px]">
              {source.slug}
            </span>
            {source.tags.length > 0 ? (
              <span className="flex flex-wrap gap-1 pt-0.5">
                {source.tags.map((tag) => (
                  <Badge
                    key={tag.key}
                    variant="outline"
                    className="border-tag/25 bg-tag-muted text-tag h-4 px-1.5 font-mono text-[10px] font-medium"
                  >
                    {tag.label}
                  </Badge>
                ))}
              </span>
            ) : null}
          </div>
        );
      },
      // Bounded width so the title never balloons on wide viewports; the
      // content-light collection column below is the flexible slack-absorber.
      meta: { truncate: true, width: "w-[19rem]" },
    },
    {
      id: "kind",
      header: t("columns.kind"),
      cell: ({ row }) => (
        <KindBadge kind={row.original.kind} label={t(`kind.${row.original.kind}`)} />
      ),
      meta: { width: "w-16", hideBelow: "md" },
    },
    {
      id: "classification",
      // Short header ("Klass"/"Class") so the icon-tight column doesn't truncate
      // it; the full term lives on the chip's tooltip and the detail page.
      header: tClassification("shortTitle"),
      cell: ({ row }) => (
        <SourceClassificationChip
          authorityTier={row.original.authorityTier}
          sensitivity={row.original.sensitivity}
        />
      ),
      meta: { width: "w-20", hideBelow: "md" },
    },
    {
      id: "collection",
      header: t("columns.collection"),
      cell: ({ row }) => (
        <span className="flex min-w-0 items-center gap-1.5">
          <Link
            href={`/collections/${row.original.collectionSlug}`}
            title={row.original.collectionName}
            className="text-muted-foreground hover:text-foreground truncate text-[12px] underline-offset-4 hover:underline"
          >
            {row.original.collectionName}
          </Link>
          <ServiceChips services={row.original.services} anchor="knowledge" compact />
        </span>
      ),
      // Flexible (no fixed width): absorbs the table's leftover space so the
      // title column stays bounded and the columns don't drift apart.
      meta: { truncate: true, hideBelow: "lg", minWidth: "min-w-[10rem]" },
    },
    {
      id: "documents",
      header: t("columns.documents"),
      // Dataset sources hold tabular files, not documents — "0" would be a
      // lie for a healthy source, so they get their own file/row tally (and
      // an honest waiting line before the first pull lands).
      cell: ({ row }) =>
        row.original.tabularFileCount !== null ? (
          <span className="font-mono text-[12px]">
            {row.original.tabularFileCount === 0
              ? t("tabularEmpty")
              : t("tabularCell", {
                  files: row.original.tabularFileCount,
                  rows: row.original.tabularRowCount ?? 0,
                })}
          </span>
        ) : (
          <span className="font-mono text-[12px]">
            {format.number(row.original.documentCount)}
            {row.original.failedDocumentCount > 0 ? (
              <span className="text-warning ml-2">
                {t("failedCount", { count: row.original.failedDocumentCount })}
              </span>
            ) : null}
          </span>
        ),
      meta: { width: "w-28", hideBelow: "sm" },
    },
    {
      id: "status",
      header: t("columns.status"),
      cell: ({ row }) => {
        const { attention, healthReason, runStatus, runPagesCount, runPagesTotal } = row.original;
        // Live activity outranks health: an in-flight crawl run (web rows) or
        // mid-ingest documents (push/upload rows) is what the operator is
        // waiting on right now; the health verdict returns when the run ends.
        if (runStatus) {
          return (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <RunStatusPill status={runStatus} terminationReason={null} />
              {runStatus === "running" && runPagesCount !== null ? (
                <span className="text-muted-foreground font-mono text-[11px]">
                  {runPagesTotal
                    ? `${format.number(runPagesCount)}/${format.number(runPagesTotal)}`
                    : format.number(runPagesCount)}
                </span>
              ) : null}
            </span>
          );
        }
        if (row.original.indexingDocumentCount > 0) {
          return (
            <Badge variant="soft">
              {t("status.indexing", { count: row.original.indexingDocumentCount })}
            </Badge>
          );
        }
        if (!attention) {
          return <span className="text-muted-foreground text-[12px]">{t("status.ok")}</span>;
        }
        const badge = (
          <Badge variant="outline" className="border-warning/30 text-warning">
            {t("status.attention")}
          </Badge>
        );
        return healthReason ? (
          <Tooltip>
            <TooltipTrigger render={badge} />
            <TooltipContent>{healthReason}</TooltipContent>
          </Tooltip>
        ) : (
          badge
        );
      },
      // Wide enough for the running pill + page-count pair.
      meta: { width: "w-28", hideBelow: "md" },
    },
    {
      id: "nextRun",
      header: t("columns.nextRun"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">
          <NextRunCell nextRun={row.original.nextRun} />
        </span>
      ),
      meta: { width: "w-28", hideBelow: "xl" },
    },
    {
      id: "created",
      header: t("columns.created"),
      cell: ({ row }) => (
        <CreatedByCell
          createdAtIso={row.original.createdAt}
          createdBy={row.original.createdBy}
          createdByIsSelf={row.original.createdByIsSelf}
        />
      ),
      meta: { width: "w-36", hideBelow: "lg" },
    },
    {
      id: "actions",
      header: "",
      cell: ({ row }) => {
        const s = row.original;
        const isWeb = s.kind === "web" && s.crawlSourceId;
        return (
          <div className="flex items-center justify-end">
            <ResourceTagEditor
              compact
              target={
                isWeb
                  ? { kind: "crawl_source", id: s.crawlSourceId! }
                  : { kind: "data_source", id: s.id }
              }
              aiSuggest={isWeb ? { type: "crawl_source", resourceId: s.crawlSourceId! } : undefined}
              initialTags={s.tags}
            />
            {/* Manual uploads are files inside a collection — no standalone
                run/pause/delete, so they keep just the tag editor. */}
            {s.kind !== "manual_upload" ? (
              <SourceOverviewRowActions
                row={{
                  id: s.id,
                  kind: s.kind,
                  name: s.name,
                  collectionSlug: s.collectionSlug,
                  crawlSourceId: s.crawlSourceId,
                  paused: s.paused,
                  runId: s.runId,
                  failedDocumentCount: s.failedDocumentCount,
                  services: s.services,
                }}
              />
            ) : null}
          </div>
        );
      },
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
