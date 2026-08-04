import type { Metadata } from "next";
import {
  ArrowRight,
  Blocks,
  Library,
  Sparkles,
  TrendingUp,
  TriangleAlert,
  Users,
} from "lucide-react";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";

import { authorize, authzFromSession } from "@/lib/auth/authz";
import { loadServiceCommandView } from "@/lib/services/command-view";
import type { ServiceOverview } from "@/lib/services/overview";
import type { ServiceQueryStats } from "@/lib/services/query-stats";
import {
  listServiceMigrationInboxCommand,
  type ServiceMigrationInbox,
} from "@/lib/commands/services";
import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { ChannelIcon } from "./_components/channel-meta";
import { cardIssueContent, LIFECYCLE_TONE, topIssue } from "./_components/issue-content";
import { BlockedGrantRow, MigrateEligibleButton } from "./_components/migration-inbox";
import { ServiceCreateActions } from "./_components/service-create-actions";
import { ServiceModelExplainer } from "./_components/service-model-explainer";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Services");
  return { title: t("metaTitle") };
}

export default async function ServicesPage() {
  const { ability } = await authorize();
  if (!ability.can("read", "Service")) redirect("/");

  const canMigrate = ability.can("create", "Service") && ability.can("manage", "ApiKey");
  const [t, view, inbox] = await Promise.all([
    getTranslations("Services"),
    loadServiceCommandView(),
    canMigrate
      ? listServiceMigrationInboxCommand(await authzFromSession())
      : Promise.resolve<ServiceMigrationInbox>({ eligible: [], blocked: [] }),
  ]);
  const { ordered: overviews, queryStats } = view;

  return (
    <div className="grid gap-7">
      <PageHeader
        title={t("title")}
        subtitle={
          <span className="grid gap-1">
            <span>{t("subtitle")}</span>
            <ServiceModelExplainer />
          </span>
        }
        action={ability.can("create", "Service") ? <ServiceCreateActions /> : undefined}
      />

      {overviews.length === 0 ? (
        <EmptyState
          icon={<Blocks className="size-5" strokeWidth={1.75} aria-hidden />}
          title={t("emptyTitle")}
          description={t("emptyBody")}
          primaryAction={ability.can("create", "Service") ? <ServiceCreateActions /> : undefined}
        />
      ) : (
        <section aria-label={t("title")}>
          <ul className="grid items-stretch gap-3 md:grid-cols-2 xl:grid-cols-3">
            {overviews.map((overview) => (
              <li key={overview.detail.id} className="h-full">
                <ServiceCard
                  overview={overview}
                  stats={queryStats?.get(overview.detail.id) ?? null}
                  trackingEnabled={queryStats !== null}
                  t={t}
                />
              </li>
            ))}
          </ul>
        </section>
      )}

      {canMigrate && (inbox.eligible.length > 0 || inbox.blocked.length > 0) ? (
        <section aria-labelledby="migration-inbox-title" className="grid gap-3">
          <div className="flex items-end justify-between gap-4">
            <div className="grid gap-0.5">
              <h2 id="migration-inbox-title" className="text-[16px] font-semibold">
                {t("migrationInbox.title")}
              </h2>
              <p className="text-muted-foreground text-[12px]">{t("migrationInbox.lede")}</p>
            </div>
            {inbox.eligible.length > 0 ? (
              <MigrateEligibleButton count={inbox.eligible.length} />
            ) : null}
          </div>
          {inbox.blocked.length > 0 ? (
            <Card padding="none">
              <ul className="divide-border-subtle grid divide-y">
                {inbox.blocked.map((entry) => (
                  <BlockedGrantRow
                    key={entry.apiKeyId}
                    apiKeyId={entry.apiKeyId}
                    name={entry.name}
                    reasons={entry.reasons}
                    channels={entry.channels}
                  />
                ))}
              </ul>
            </Card>
          ) : null}
        </section>
      ) : null}

      {view.archivedCount > 0 ? (
        <p className="text-muted-foreground text-[12px]">
          {t("archivedNote", { count: view.archivedCount })}
        </p>
      ) : null}
    </div>
  );
}

type ServicesT = Awaited<ReturnType<typeof getTranslations<"Services">>>;

function ServiceCard({
  overview,
  stats,
  trackingEnabled,
  t,
}: {
  overview: ServiceOverview;
  stats: ServiceQueryStats | null;
  trackingEnabled: boolean;
  t: ServicesT;
}) {
  const { detail, channels, lifecycle } = overview;
  return (
    // `interactive` is the Card primitive's own hover treatment (surface lift +
    // ring). A `hover:border-*` utility renders nothing here: the card draws
    // its edge with `ring-1`, and Tailwind's preflight sets `border: 0`.
    // `relative` anchors the footer link's stretched overlay: the pointer the
    // hover treatment promises is honoured by the whole card navigating to the
    // footer's state-specific action; inner links sit above it with z-10.
    <Card
      interactive
      className="group relative grid h-full grid-rows-[auto_1fr_auto] gap-4 px-5 pt-5 pb-0"
    >
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{detail.name}</h2>
          <StatusBadge tone={LIFECYCLE_TONE[lifecycle.state]}>
            {t(`detail.readiness.${lifecycle.state}`)}
          </StatusBadge>
        </div>
        <p className="text-muted-foreground line-clamp-2 text-[13px] leading-relaxed">
          {detail.purpose ?? t("detail.meta.noPurpose")}
        </p>
      </div>

      {/* A real dl: the fact label has to be programmatically tied to its
          values, or a screen reader reads "Kunskap" and then three link names
          with nothing joining them. */}
      <dl className="border-border-subtle grid content-start gap-2.5 border-t pt-4">
        <FactRow label={t("card.factKnowledge")}>
          {detail.collections.length > 0 ? (
            detail.collections.map((collection) => (
              <Link
                key={collection.collectionId}
                href={`/collections/${collection.slug}`}
                className="border-border-subtle bg-background hover:border-border relative z-10 inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px]"
              >
                <Library className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
                <span className="truncate">{collection.name}</span>
              </Link>
            ))
          ) : (
            <span className="text-muted-foreground text-[12px]">{t("card.noKnowledgeYet")}</span>
          )}
        </FactRow>
        <FactRow label={t("card.factChannels")}>
          {channels.length > 0 ? (
            channels.map((channel) => (
              <span
                key={channel.id}
                className="border-border-subtle bg-background inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px]"
              >
                <ChannelIcon channel={channel.channel} mode={channel.mode} />
                <span className="truncate">{channel.label}</span>
                <span className="text-muted-foreground border-border-subtle shrink-0 border-l pl-1.5 font-mono text-[10.5px] tracking-[0.08em] whitespace-nowrap uppercase">
                  {t(`mode.short.${channel.mode}`)}
                </span>
              </span>
            ))
          ) : (
            <span className="text-muted-foreground text-[12px]">{t("card.noChannelsYet")}</span>
          )}
        </FactRow>
        <FactRow label={t("card.factAudience")}>
          {detail.audience ? (
            <span className="border-border-subtle bg-background inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px]">
              <Users className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
              <span className="truncate">{detail.audience}</span>
            </span>
          ) : (
            <span className="text-muted-foreground text-[12px]">
              {t("card.audienceMissing")}
              {" · "}
              <Link
                href={`/services/${detail.slug}`}
                className="text-foreground/80 hover:text-foreground relative z-10 underline underline-offset-4"
              >
                {t("card.audienceAdd")}
              </Link>
            </span>
          )}
        </FactRow>
      </dl>

      <CardFooter overview={overview} stats={stats} trackingEnabled={trackingEnabled} t={t} />
    </Card>
  );
}

function FactRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[76px_1fr] items-start gap-3">
      <dt className="text-muted-foreground pt-1.5 font-mono text-[10.5px] tracking-[0.08em] uppercase">
        {label}
      </dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-1.5">{children}</dd>
    </div>
  );
}

/**
 * One concrete next action per state: usage + open when ready, the top issue +
 * its fix when something drifted, "Fortsätt bygget" while the declaration is a
 * draft.
 */
function CardFooter({
  overview,
  stats,
  trackingEnabled,
  t,
}: {
  overview: ServiceOverview;
  stats: ServiceQueryStats | null;
  trackingEnabled: boolean;
  t: ServicesT;
}) {
  const { detail, lifecycle } = overview;

  if (lifecycle.state === "attention") {
    const issue = topIssue(lifecycle.issues);
    const content = issue ? cardIssueContent(issue, detail, t) : null;
    return (
      <div className="border-border-subtle bg-warning-muted -mx-5 flex items-center justify-between gap-4 border-t px-5 py-3">
        <span className="flex min-w-0 items-start gap-1.5 text-[12px] leading-snug">
          <TriangleAlert className="text-warning mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0">{content?.text}</span>
        </span>
        <FooterLink
          href={content?.href ?? `/services/${detail.slug}`}
          label={content?.linkLabel ?? t("openService")}
        />
      </div>
    );
  }

  if (lifecycle.state === "draft") {
    return (
      <div className="border-border-subtle bg-surface-2/60 -mx-5 flex items-center justify-between gap-4 border-t px-5 py-3">
        <span className="text-muted-foreground flex items-center gap-1.5 text-[12px]">
          <Sparkles className="size-3.5" aria-hidden />
          {t("card.draft")}
        </span>
        <FooterLink href={`/services/${detail.slug}/setup`} label={t("card.continueBuild")} />
      </div>
    );
  }

  if (lifecycle.state === "building" || lifecycle.state === "updating") {
    const { readyDocuments, pendingDocuments } = lifecycle.progress;
    return (
      <div className="border-border-subtle bg-surface-2/60 -mx-5 flex items-center justify-between gap-4 border-t px-5 py-3">
        <span className="text-muted-foreground flex items-center gap-1.5 text-[12px]">
          <Sparkles className="size-3.5" aria-hidden />
          {t("card.indexing", {
            ready: readyDocuments,
            total: readyDocuments + pendingDocuments,
          })}
        </span>
        <FooterLink href={`/services/${detail.slug}`} label={t("openService")} />
      </div>
    );
  }

  return (
    <div className="border-border-subtle -mx-5 flex items-center justify-between gap-4 border-t px-5 py-3">
      <span className="text-muted-foreground flex items-center gap-1.5 text-[12px]">
        <TrendingUp className="size-3.5" aria-hidden />
        {trackingEnabled ? t("card.queries7d", { count: stats?.total7d ?? 0 }) : t("card.noStats")}
      </span>
      <FooterLink href={`/services/${detail.slug}`} label={t("openService")} />
    </div>
  );
}

function FooterLink({ href, label }: { href: string; label: string }) {
  return (
    // Stretched link: the after-overlay fills the (relative) card, so a click
    // anywhere follows the footer action. Hover anywhere underlines the label
    // (`group-hover`), keeping the affordance and the feedback in one place.
    <Link
      href={href}
      className="text-brand inline-flex shrink-0 items-center gap-1 text-[12px] font-semibold underline-offset-4 group-hover:underline after:absolute after:inset-0 after:content-[''] hover:underline"
    >
      {label}
      <ArrowRight className="size-3.5" aria-hidden />
    </Link>
  );
}
