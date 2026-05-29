import type { Metadata } from "next";
import type { ComponentType } from "react";
import { getFormatter, getNow, getTranslations } from "next-intl/server";
import {
  AlertTriangle,
  ArrowRight,
  Database,
  Gauge,
  Globe,
  Library,
  Plug,
  RefreshCw,
} from "lucide-react";

import { Link } from "@/i18n/navigation";
import { listCollectionsWithStats, type CollectionWithStats } from "@/lib/providers/collections";
import { listProviderCredentials } from "@/lib/providers/credentials";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import { collectionHealthSummaries, loadHealthAggregates } from "@/lib/health/aggregates";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { listAllDataSources } from "@/lib/data-sources/data-sources";
import { formatCost } from "@/lib/format";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NewCollectionDialog } from "./new-collection-dialog";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Dashboard");
  return { title: t("metaTitle") };
}

export default async function DashboardPage() {
  const [collections, sources, mcpServers, models, credentials, health, t, format, now] =
    await Promise.all([
      listCollectionsWithStats(),
      listAllDataSources(),
      listMcpServers(),
      listEmbeddingModels(),
      listProviderCredentials(),
      loadHealthAggregates("24h"),
      getTranslations("Dashboard"),
      getFormatter(),
      getNow(),
    ]);

  const credentialLabels = new Map(credentials.map((c) => [c.id, c.label]));
  const defaultEmbeddingModelId = models.find((m) => m.isDefault)?.id;
  const modelsWithProvider = models.map((m) => ({
    id: m.id,
    name: m.name,
    providerLabel: credentialLabels.get(m.providerCredentialId) ?? "Unknown",
  }));

  const healthByCollection = await collectionHealthSummaries(collections.map((c) => c.id));
  const attentionCollections = collections
    .map((collection) => ({
      collection,
      attention: healthByCollection.get(collection.id)?.needAttention ?? 0,
    }))
    .filter((row) => row.attention > 0)
    .sort((a, b) => b.attention - a.attention)
    .slice(0, 4);

  const operatorCollections = collections.filter((c) => !c.externallyManaged);
  const totalContentItems = collections.reduce((sum, c) => sum + c.sourceCount + c.fileCount, 0);
  const webSources = sources.filter((s) => s.kind === "web").length;
  const pushSources = sources.filter((s) => s.kind === "push").length;
  const manualUploadSources = sources.filter((s) => s.kind === "manual_upload").length;
  const runsWithIssues = health.runsFailed + health.runsPartial;
  const terminalRuns = health.runsCompleted + runsWithIssues;
  const mostRecentCollection = mostRecentByCrawl(operatorCollections);

  return (
    <div className="grid gap-8">
      <PageHeader
        title={t("header.title")}
        subtitle={t("header.subtitle")}
        action={
          <NewCollectionDialog
            availableModels={modelsWithProvider}
            defaultEmbeddingModelId={defaultEmbeddingModelId}
          />
        }
      />

      <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          icon={Library}
          label={t("metrics.collections")}
          value={format.number(operatorCollections.length)}
          detail={t("metrics.collectionsDetail", { count: totalContentItems })}
          href="/collections"
        />
        <MetricCard
          icon={Globe}
          label={t("metrics.crawlSources")}
          value={format.number(sources.length)}
          detail={t("metrics.crawlSourcesDetail", {
            web: webSources,
            push: pushSources,
            manualUpload: manualUploadSources,
          })}
          href="/sources"
        />
        <MetricCard
          icon={Gauge}
          label={t("metrics.successRate")}
          value={
            terminalRuns > 0
              ? format.number(health.runSuccessRate, {
                  style: "percent",
                  maximumFractionDigits: 0,
                })
              : "—"
          }
          detail={t("metrics.successRateDetail", { count: terminalRuns })}
          href="/health"
        />
        <MetricCard
          icon={Plug}
          label={t("metrics.mcpEndpoints")}
          value={format.number(mcpServers.length)}
          detail={t("metrics.mcpEndpointsDetail")}
          href="/mcp-servers"
        />
      </section>

      <section className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Card className="p-0">
          <div className="border-border-subtle flex items-center justify-between border-b px-5 py-4">
            <div>
              <h2 className="text-foreground text-base font-medium tracking-[-0.01em]">
                {t("attention.title")}
              </h2>
              <p className="text-muted-foreground text-[12px]">{t("attention.subtitle")}</p>
            </div>
            <Button
              variant="outline"
              size="sm"
              nativeButton={false}
              render={<Link href="/sources" />}
            >
              <Globe />
              {t("attention.openCrawls")}
            </Button>
          </div>
          {attentionCollections.length === 0 ? (
            <div className="grid min-h-44 place-items-center px-5 py-8 text-center">
              <div className="grid max-w-sm gap-1">
                <p className="text-foreground text-sm font-medium">{t("attention.emptyTitle")}</p>
                <p className="text-muted-foreground text-[12px]">{t("attention.emptyBody")}</p>
              </div>
            </div>
          ) : (
            <div className="divide-border-subtle divide-y">
              {attentionCollections.map(({ collection, attention }) => (
                <AttentionRow
                  key={collection.id}
                  collection={collection}
                  attention={attention}
                  lastCrawl={
                    collection.lastCrawlStartedAt
                      ? format.relativeTime(new Date(collection.lastCrawlStartedAt), now)
                      : t("attention.never")
                  }
                />
              ))}
            </div>
          )}
        </Card>

        <div className="grid gap-4">
          <Card className="grid gap-4 p-5">
            <div>
              <h2 className="text-foreground text-base font-medium tracking-[-0.01em]">
                {t("shortcuts.title")}
              </h2>
              <p className="text-muted-foreground text-[12px]">{t("shortcuts.subtitle")}</p>
            </div>
            <div className="grid gap-2">
              <NewCollectionDialog
                availableModels={modelsWithProvider}
                defaultEmbeddingModelId={defaultEmbeddingModelId}
              />
              <ShortcutLink href="/collections" icon={Library} label={t("shortcuts.collections")} />
              <ShortcutLink href="/sources" icon={RefreshCw} label={t("shortcuts.crawls")} />
              <ShortcutLink href="/mcp-servers" icon={Plug} label={t("shortcuts.mcp")} />
            </div>
          </Card>

          <Card className="grid gap-3 p-5">
            <div className="flex items-center gap-2">
              <Database className="text-muted-foreground size-4" strokeWidth={1.75} />
              <h2 className="text-foreground text-base font-medium tracking-[-0.01em]">
                {t("activity.title")}
              </h2>
            </div>
            <div className="grid gap-2 text-[12px]">
              <ActivityLine
                label={t("activity.pagesPerHour")}
                value={format.number(health.pagesIndexedPerHour, { maximumFractionDigits: 1 })}
              />
              <ActivityLine
                label={t("activity.cacheHitRatio")}
                value={format.number(health.cacheHitRatio, {
                  style: "percent",
                  maximumFractionDigits: 0,
                })}
              />
              <ActivityLine
                label={t("activity.cost")}
                value={
                  health.embedCostCurrency
                    ? formatCost(health.embedCostTotal, health.embedCostCurrency, format)
                    : "—"
                }
              />
              <ActivityLine
                label={t("activity.lastIndexed")}
                value={
                  mostRecentCollection?.lastCrawlStartedAt
                    ? format.relativeTime(new Date(mostRecentCollection.lastCrawlStartedAt), now)
                    : "—"
                }
              />
            </div>
          </Card>
        </div>
      </section>
    </div>
  );
}

function mostRecentByCrawl(collections: CollectionWithStats[]): CollectionWithStats | null {
  return collections.reduce<CollectionWithStats | null>((latest, collection) => {
    if (!collection.lastCrawlStartedAt) return latest;
    if (!latest?.lastCrawlStartedAt) return collection;
    return new Date(collection.lastCrawlStartedAt).getTime() >
      new Date(latest.lastCrawlStartedAt).getTime()
      ? collection
      : latest;
  }, null);
}

function MetricCard({
  icon: Icon,
  label,
  value,
  detail,
  href,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  label: string;
  value: string;
  detail: string;
  href: string;
}) {
  return (
    <Link href={href} className="group block">
      <Card interactive className="grid gap-3 px-4 py-3">
        <div className="flex items-center justify-between">
          <div className="text-muted-foreground flex items-center gap-1.5 text-[11px] tracking-wide uppercase">
            <Icon className="size-4" strokeWidth={1.5} />
            <span>{label}</span>
          </div>
          <ArrowRight
            className="text-muted-foreground size-4 opacity-0 transition-opacity group-hover:opacity-100"
            strokeWidth={1.75}
          />
        </div>
        <div>
          <div className="text-foreground text-[24px] leading-7 font-semibold tracking-[-0.015em]">
            {value}
          </div>
          <div className="text-muted-foreground mt-1 text-[12px]">{detail}</div>
        </div>
      </Card>
    </Link>
  );
}

function AttentionRow({
  collection,
  attention,
  lastCrawl,
}: {
  collection: CollectionWithStats;
  attention: number;
  lastCrawl: string;
}) {
  return (
    <Link
      href={`/collections/${collection.slug}`}
      className="hover:bg-surface-2 flex items-center justify-between gap-4 px-5 py-3 transition-colors"
    >
      <div className="min-w-0">
        <div className="text-foreground truncate text-sm font-medium">{collection.name}</div>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 font-mono text-[11px]">
          <span>{collection.slug}</span>
          <span aria-hidden>·</span>
          <span>{lastCrawl}</span>
        </div>
      </div>
      <Badge variant="warning" className="shrink-0 gap-1">
        <AlertTriangle className="size-3" strokeWidth={1.75} />
        <span>{attention}</span>
      </Badge>
    </Link>
  );
}

function ShortcutLink({
  href,
  icon: Icon,
  label,
}: {
  href: string;
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  label: string;
}) {
  return (
    <Button
      variant="outline"
      className="justify-start"
      nativeButton={false}
      render={<Link href={href} />}
    >
      <Icon />
      {label}
    </Button>
  );
}

function ActivityLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-foreground font-mono">{value}</span>
    </div>
  );
}
