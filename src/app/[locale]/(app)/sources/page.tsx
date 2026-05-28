import type { Metadata } from "next";
import { Globe } from "lucide-react";
import { and, desc, inArray } from "drizzle-orm";
import { getFormatter, getNow, getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { HealthBadge } from "@/components/health-badge";
import { formatCost } from "@/lib/format";
import { db } from "@/lib/db/client";
import { crawlRun } from "@/lib/db/schema";
import { computeSourceHealth } from "@/lib/health/source-health";
import { listAllCrawlSources } from "@/lib/sources/crawl-sources";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { RunStatusPill } from "@/app/[locale]/(app)/_components/run-status-pill";
import { NewSourceDialog } from "@/app/[locale]/(app)/collections/[slug]/new-source-dialog";
import { SourceRowActions } from "./source-row-actions";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Sources.index");
  return { title: t("metaTitle") };
}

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

export default async function SourcesIndexPage() {
  const [sources, collections, t, format, now] = await Promise.all([
    listAllCrawlSources(),
    listCollectionsWithStats(),
    getTranslations("Sources.index"),
    getFormatter(),
    getNow(),
  ]);
  const availableCollections = collections
    .filter((c) => !c.externallyManaged)
    .map((c) => ({ slug: c.slug, name: c.name, embeddingModelName: c.modelName }));

  const sourceIds = sources.map((s) => s.id);
  const [lastTerminal, inflight] = sourceIds.length
    ? await Promise.all([
        db
          .select()
          .from(crawlRun)
          .where(
            and(
              inArray(crawlRun.crawlSourceId, sourceIds),
              inArray(crawlRun.status, ["completed", "failed", "cancelled"]),
            ),
          )
          .orderBy(crawlRun.crawlSourceId, desc(crawlRun.createdAt)),
        db
          .select()
          .from(crawlRun)
          .where(
            and(
              inArray(crawlRun.crawlSourceId, sourceIds),
              inArray(crawlRun.status, ["queued", "running"]),
            ),
          ),
      ])
    : [[], []];

  const lastBySource = new Map<string, (typeof lastTerminal)[number]>();
  for (const row of lastTerminal) {
    if (!lastBySource.has(row.crawlSourceId)) lastBySource.set(row.crawlSourceId, row);
  }
  const inflightBySource = new Map<string, (typeof inflight)[number]>();
  for (const row of inflight) inflightBySource.set(row.crawlSourceId, row);

  return (
    <div>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={<NewSourceDialog availableCollections={availableCollections} />}
      />

      {sources.length === 0 ? (
        <EmptyState
          icon={<Globe className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
        />
      ) : (
        <Card className="overflow-hidden p-0">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.url")}
                </TableHead>
                <TableHead className="text-muted-foreground w-20 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.cadence")}
                </TableHead>
                <TableHead className="text-muted-foreground w-16 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.health")}
                </TableHead>
                <TableHead className="text-muted-foreground w-24 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.lastStatus")}
                </TableHead>
                <TableHead className="text-muted-foreground w-36 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.lastRun")}
                </TableHead>
                <TableHead className="text-muted-foreground w-28 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.cost30d")}
                </TableHead>
                <TableHead className="text-muted-foreground w-24 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.collections")}
                </TableHead>
                <TableHead className="w-10 pr-4" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {sources.map((s) => {
                const last = lastBySource.get(s.id) ?? null;
                const running = inflightBySource.get(s.id) ?? null;
                const statusRun = running ?? last;
                const health = s.paused
                  ? ({ kind: "paused", reason: "" } as const)
                  : computeSourceHealth({
                      source: {
                        refreshIntervalMinutes: s.refreshIntervalMinutes,
                        nextRefreshAt: s.nextRefreshAt,
                      },
                      lastRun: last,
                      runningRun: running,
                      p95DurationMs: null,
                    });
                return (
                  <TableRow key={s.id}>
                    <TableCell className="px-4 py-2 font-mono text-[12px]">
                      <Link
                        href={`/sources/${s.id}`}
                        className="text-foreground hover:text-brand block truncate underline-offset-4 hover:underline"
                      >
                        {s.url}
                      </Link>
                    </TableCell>
                    <TableCell className="py-2 font-mono text-[12px]">
                      {formatCadence(s.refreshIntervalMinutes)}
                    </TableCell>
                    <TableCell className="py-2">
                      {health.kind === "ok" ? (
                        <span className="text-muted-foreground text-[12px]">{t("ok")}</span>
                      ) : (
                        <HealthBadge kind={health.kind} reason={health.reason} />
                      )}
                    </TableCell>
                    <TableCell className="py-2">
                      {statusRun ? (
                        <RunStatusPill
                          status={statusRun.status}
                          terminationReason={statusRun.terminationReason}
                        />
                      ) : (
                        <span className="text-muted-foreground text-[12px]">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground py-2 text-[12px]">
                      {last?.finishedAt
                        ? format.relativeTime(new Date(last.finishedAt), now)
                        : running
                          ? t("runInFlight")
                          : "—"}
                    </TableCell>
                    <TableCell className="text-muted-foreground py-2 font-mono text-[12px]">
                      {s.embedCostCurrency
                        ? formatCost(s.embedCost30d, s.embedCostCurrency, format)
                        : "—"}
                    </TableCell>
                    <TableCell className="text-muted-foreground py-2 text-[12px]">
                      {s.collections.length === 0 ? (
                        <span className="text-warning">{t("noCollections")}</span>
                      ) : (
                        format.number(s.collections.length)
                      )}
                    </TableCell>
                    <TableCell className="py-2 pr-4">
                      <SourceRowActions
                        sourceId={s.id}
                        sourceUrl={s.url}
                        linkedCollections={s.collections.map((c) => ({ name: c.name }))}
                      />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
