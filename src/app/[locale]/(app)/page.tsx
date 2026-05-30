import type { Metadata } from "next";
import type { ComponentType, ReactNode } from "react";
import { getFormatter, getNow, getTranslations } from "next-intl/server";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Database,
  ExternalLink,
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
import { auditLogStats } from "@/lib/audit/queries";
import { langfuseExportStatus } from "@/lib/otel/langfuse-status";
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
  const [collections, sources, mcpServers, models, credentials, health, audit, t, format, now] =
    await Promise.all([
      listCollectionsWithStats(),
      listAllDataSources(),
      listMcpServers(),
      listEmbeddingModels(),
      listProviderCredentials(),
      loadHealthAggregates("24h"),
      auditLogStats(),
      getTranslations("Dashboard"),
      getFormatter(),
      getNow(),
    ]);
  const langfuse = langfuseExportStatus();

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

      <section className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Card className="grid content-start gap-3 p-5">
          <div className="flex items-center gap-2">
            <AlertTriangle className="text-muted-foreground size-4" strokeWidth={1.75} />
            <h2 className="text-foreground text-base font-medium tracking-[-0.01em]">
              {t("attention.title")}
            </h2>
          </div>
          {attentionCollections.length === 0 ? (
            <p className="text-muted-foreground text-[12px]">{t("attention.emptyTitle")}</p>
          ) : (
            <div className="grid gap-1">
              {attentionCollections.map(({ collection, attention }) => (
                <Link
                  key={collection.id}
                  href={`/collections/${collection.slug}`}
                  className="hover:bg-surface-2 -mx-2 flex items-center justify-between gap-2 rounded-md px-2 py-1 transition-colors"
                >
                  <span className="text-foreground truncate text-[12px]">{collection.name}</span>
                  <Badge variant="warning" className="shrink-0 gap-1">
                    <AlertTriangle className="size-3" strokeWidth={1.75} />
                    {attention}
                  </Badge>
                </Link>
              ))}
            </div>
          )}
          <Link
            href="/sources"
            className="text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1.5 text-[12px] transition-colors"
          >
            <Globe className="size-3.5" strokeWidth={1.75} />
            {t("attention.openCrawls")}
          </Link>
        </Card>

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

        <Card className="grid gap-3 p-5">
          <div className="flex items-center gap-2">
            <Activity className="text-muted-foreground size-4" strokeWidth={1.75} />
            <h2 className="text-foreground text-base font-medium tracking-[-0.01em]">
              {t("status.title")}
            </h2>
          </div>
          <div className="grid gap-1">
            <StatusRow
              label={t("status.auditLabel")}
              badge={<Badge variant="success">{t("status.active")}</Badge>}
              detail={t("status.auditDetail", {
                count: audit.total,
                last: audit.lastTs
                  ? format.relativeTime(new Date(audit.lastTs), now)
                  : t("status.never"),
              })}
              href="/audit"
            />
            <StatusRow
              label={t("status.tracingLabel")}
              badge={
                <Badge variant={langfuse.enabled ? "success" : "outline"}>
                  {langfuse.enabled ? t("status.connected") : t("status.off")}
                </Badge>
              }
              detail={
                langfuse.enabled
                  ? t("status.tracingOn", { env: langfuse.environment })
                  : t("status.tracingOff")
              }
              externalHref={langfuse.enabled ? (langfuse.host ?? undefined) : undefined}
            />
          </div>
        </Card>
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

function StatusRow({
  label,
  badge,
  detail,
  href,
  externalHref,
}: {
  label: string;
  badge: ReactNode;
  detail: string;
  href?: string;
  externalHref?: string;
}) {
  const TrailingIcon = externalHref ? ExternalLink : href ? ArrowRight : null;
  const body = (
    <div className="flex items-center justify-between gap-3">
      <div className="grid min-w-0 gap-0.5">
        <span className="text-foreground text-[13px] font-medium">{label}</span>
        <span className="text-muted-foreground truncate text-[11px]">{detail}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {badge}
        {TrailingIcon ? (
          <TrailingIcon className="text-muted-foreground size-3.5" strokeWidth={1.75} />
        ) : null}
      </div>
    </div>
  );
  const cls = "hover:bg-surface-2 -mx-2 block rounded-md px-2 py-1.5 transition-colors";
  if (href)
    return (
      <Link href={href} className={cls}>
        {body}
      </Link>
    );
  if (externalHref)
    return (
      <a href={externalHref} target="_blank" rel="noopener noreferrer" className={cls}>
        {body}
      </a>
    );
  return <div className="px-2 py-1.5">{body}</div>;
}
