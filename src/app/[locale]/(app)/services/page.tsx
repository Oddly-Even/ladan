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
import { loadServiceCommandView, serviceRowHref } from "@/lib/services/command-view";
import {
  buildServiceOverview,
  buildServiceOverviewContext,
  type ServiceOverview,
} from "@/lib/services/overview";
import { listServiceDetails } from "@/lib/services/store";
import type { ServiceQueryStats } from "@/lib/services/query-stats";
import { groupTagsByResourceId, listResourceTags } from "@/lib/resource-tags";
import {
  listServiceMigrationInboxCommand,
  type ServiceMigrationInbox,
} from "@/lib/commands/services";
import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { ListFilterControls, type ListSelectFilter } from "../_components/list-filter-controls";
import { ListPagination } from "../_components/list-pagination";
import { ChannelIcon } from "./_components/channel-meta";
import { cardIssueContent, LIFECYCLE_TONE, topIssue } from "./_components/issue-content";
import { BlockedGrantRow, MigrateEligibleButton } from "./_components/migration-inbox";
import { ServiceCreateActions } from "./_components/service-create-actions";
import { DirectAccessDialog } from "./_components/direct-access-dialog";
import { listCollections } from "@/lib/providers/collections";
import { ServiceModelExplainer } from "./_components/service-model-explainer";
import { ServicesTable, type ServiceTableRow } from "./_components/services-table";
import {
  channelFacetValue,
  groupLabelFor,
  matchesFilters,
  orderByGroup,
  paginate,
  queriesFor,
  REGISTRY_GROUPINGS,
  REGISTRY_SORTS,
  sortEntries,
  type RegistryEntry,
  type RegistryGrouping,
  type RegistrySort,
  type RegistryState,
} from "./_components/registry";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function allParams(value: string | string[] | undefined): string[] {
  if (Array.isArray(value)) return value.filter(Boolean);
  return value ? [value] : [];
}

function positiveInt(value: string, fallback = 1): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const STATUSES: RegistryState[] = [
  "attention",
  "draft",
  "building",
  "updating",
  "ready",
  "archived",
];

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Services");
  return { title: t("metaTitle") };
}

export default async function ServicesPage({ searchParams }: { searchParams: SearchParams }) {
  const { ability } = await authorize();
  if (!ability.can("read", "Service")) redirect("/");

  const canEdit = ability.can("update", "Service");
  const canMigrate = ability.can("create", "Service") && ability.can("manage", "ApiKey");
  const [params, t, tSort, tCommon, view, inbox] = await Promise.all([
    searchParams,
    getTranslations("Services"),
    getTranslations("Sort"),
    getTranslations("Common"),
    loadServiceCommandView(),
    canMigrate
      ? listServiceMigrationInboxCommand(await authzFromSession())
      : Promise.resolve<ServiceMigrationInbox>({ eligible: [], blocked: [] }),
  ]);
  const { ordered: overviews, attention, queryStats } = view;

  const tagsByService = groupTagsByResourceId(
    await listResourceTags(
      "service",
      overviews.map((o) => o.detail.id),
    ),
  );

  const activeEntries: RegistryEntry[] = overviews.map((overview) => ({
    overview,
    state: overview.lifecycle.state,
    tags: (tagsByService.get(overview.detail.id) ?? []).filter((tag) => tag.scope === "content"),
    queries7d: queriesFor(overview, queryStats),
  }));

  // --- URL state -----------------------------------------------------------
  const query = firstParam(params.q);
  const statusParam = firstParam(params.status);
  const status: RegistryState | "all" = STATUSES.includes(statusParam as RegistryState)
    ? (statusParam as RegistryState)
    : "all";

  // The command view is the ACTIVE working set, so archived services would make
  // `?status=archived` (linked from the archived count) dead-end in the
  // filtered-empty state. They are a cold path: load them only when asked, and
  // give them the registry-only `archived` state rather than a lifecycle fold —
  // an archived service's readiness is not a question anyone is asking.
  const entries: RegistryEntry[] =
    status === "archived" ? await loadArchivedEntries() : activeEntries;
  const collectionFilter = allParams(params.collection);
  const channelFilter = allParams(params.channel);
  const tagFilter = allParams(params.tag);
  const sortParam = firstParam(params.sort);
  const sort: RegistrySort = REGISTRY_SORTS.includes(sortParam as RegistrySort)
    ? (sortParam as RegistrySort)
    : "nameAsc";
  const groupParam = firstParam(params.groupBy);
  const grouping: RegistryGrouping = REGISTRY_GROUPINGS.includes(groupParam as RegistryGrouping)
    ? (groupParam as RegistryGrouping)
    : "none";

  const filters = {
    query,
    status,
    collections: collectionFilter,
    channels: channelFilter,
    tags: tagFilter,
  };
  const matched = entries.filter((entry) => matchesFilters(entry, filters));
  const labelOf = (entry: RegistryEntry) =>
    groupLabelFor(entry, grouping, {
      status: (state) => t(`detail.readiness.${state}`),
      untagged: t("table.untagged"),
    });
  const ordered = orderByGroup(sortEntries(matched, sort), labelOf);
  const { page, pageCount, slice } = paginate(ordered, positiveInt(firstParam(params.page)));

  const rows: ServiceTableRow[] = slice.map((entry) => {
    const { overview } = entry;
    const { detail, lifecycle } = overview;
    const issue = topIssue(lifecycle.issues);
    return {
      id: detail.id,
      slug: detail.slug,
      name: detail.name,
      purpose: detail.purpose,
      audience: detail.audience,
      state: entry.state,
      // An archived row still carries a computed lifecycle underneath, so
      // taking the tone from it would paint "Arkiverad" green. Archived is a
      // neutral fact, not a readiness verdict.
      tone: entry.state === "archived" ? "neutral" : LIFECYCLE_TONE[lifecycle.state],
      href: serviceRowHref(overview, {
        canEdit,
        issueHref: issue ? cardIssueContent(issue, detail, t).href : null,
      }),
      collections: detail.collections.map((c) => ({
        collectionId: c.collectionId,
        slug: c.slug,
        name: c.name,
      })),
      channels: overview.channels.map((c) => ({
        id: c.id,
        label: c.label,
        channel: c.channel,
        mode: c.mode,
      })),
      tags: entry.tags.map((tag) => ({ id: tag.id, label: tag.label })),
      queries7d: entry.queries7d,
      group: labelOf(entry),
    };
  });

  // Every knowledge space on the deployment, for the direct-access quick create
  // (the facet options below only cover collections already attached).
  const allCollections = (await listCollections()).map((c) => ({ id: c.id, name: c.name }));

  // --- Facet options, built from the data that actually exists --------------
  const collectionOptions = dedupeOptions(
    entries.flatMap((entry) =>
      entry.overview.detail.collections.map((c) => ({ value: c.collectionId, label: c.name })),
    ),
  );
  const channelOptions = dedupeOptions(
    entries.flatMap((entry) =>
      entry.overview.channels.map((c) => ({
        value: channelFacetValue(c),
        label:
          c.channel?.type === "integration" ? c.channel.vendorLabel : t(`mode.short.${c.mode}`),
      })),
    ),
  );
  const tagOptions = dedupeOptions(
    entries.flatMap((entry) => entry.tags.map((tag) => ({ value: tag.key, label: tag.label }))),
  );

  const filterControls: ListSelectFilter[] = [
    {
      name: "status",
      label: t("filters.status"),
      value: status,
      options: [
        { value: "all", label: t("filters.allStatuses") },
        ...STATUSES.filter((s) => s !== "archived" || view.archivedCount > 0).map((s) => ({
          value: s,
          label: t(`detail.readiness.${s}`),
        })),
      ],
    },
    {
      name: "collection",
      label: t("filters.knowledge"),
      multiple: true,
      values: collectionFilter,
      options: collectionOptions,
    },
    {
      name: "channel",
      label: t("filters.channel"),
      multiple: true,
      values: channelFilter,
      options: channelOptions,
    },
    {
      name: "tag",
      label: t("filters.tag"),
      multiple: true,
      values: tagFilter,
      options: tagOptions,
    },
  ];

  const searchParamsForPagination = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const v of allParams(value)) searchParamsForPagination.append(key, v);
  }

  const hasActiveFilters =
    query.trim() !== "" ||
    status !== "all" ||
    collectionFilter.length > 0 ||
    channelFilter.length > 0 ||
    tagFilter.length > 0;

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
        action={
          ability.can("create", "Service") ? (
            <div className="flex items-center gap-2">
              <DirectAccessDialog collections={allCollections} />
              <ServiceCreateActions />
            </div>
          ) : undefined
        }
      />

      {overviews.length === 0 ? (
        <EmptyState
          icon={<Blocks className="size-5" strokeWidth={1.75} aria-hidden />}
          title={t("emptyTitle")}
          description={t("emptyBody")}
          primaryAction={ability.can("create", "Service") ? <ServiceCreateActions /> : undefined}
        />
      ) : (
        <>
          {/* Zone 1 — triage. Absent entirely when nothing is broken: the
              absence IS the signal, and an "allt är bra" placeholder card would
              be decoration competing with the registry below. */}
          {attention.length > 0 ? (
            <section aria-labelledby="services-attention-title" className="grid gap-3">
              <div className="grid gap-0.5">
                <h2 id="services-attention-title" className="text-[16px] font-semibold">
                  {t("zones.attention.title", { count: attention.length })}
                </h2>
                <p className="text-muted-foreground text-[12px]">{t("zones.attention.lede")}</p>
              </div>
              <ul className="grid items-stretch gap-3 md:grid-cols-2 xl:grid-cols-3">
                {attention.map((overview) => (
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
          ) : null}

          {/* Zone 2 — the registry. */}
          <section aria-labelledby="services-registry-title" className="grid gap-3">
            <div className="grid gap-0.5">
              <h2 id="services-registry-title" className="text-[16px] font-semibold">
                {t("zones.registry.title", { count: entries.length })}
              </h2>
              <p className="text-muted-foreground text-[12px]">
                {attention.length === 0 ? t("zones.registry.allHealthy") : t("zones.registry.lede")}
              </p>
            </div>

            <div>
              <ListFilterControls
                query={query}
                searchLabel={t("filters.searchLabel")}
                searchPlaceholder={t("filters.searchPlaceholder")}
                resetLabel={t("filters.reset")}
                emptyLabel={tCommon("noMatches")}
                facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
                resultSummary={t("filters.resultSummary", { count: ordered.length })}
                filters={filterControls}
                sort={{
                  value: sort,
                  label: tSort("label"),
                  options: REGISTRY_SORTS.filter(
                    // Hidden rather than shown-and-broken: with tracking off
                    // every row is "—", so sorting by it would do nothing.
                    (value) => value !== "queriesDesc" || queryStats !== null,
                  ).map((value) => ({ value, label: t(`sort.${value}`) })),
                }}
                groupBy={{
                  value: grouping,
                  label: t("groupBy.label"),
                  options: REGISTRY_GROUPINGS.map((value) => ({
                    value,
                    label: t(`groupBy.${value}`),
                  })),
                }}
              />

              {rows.length === 0 ? (
                <EmptyState
                  icon={<Blocks className="size-5" strokeWidth={1.75} aria-hidden />}
                  title={t("emptyFiltered.title")}
                  description={t("emptyFiltered.body")}
                />
              ) : (
                <>
                  <ServicesTable rows={rows} />
                  <ListPagination
                    pathname="/services"
                    searchParams={searchParamsForPagination}
                    currentPage={page}
                    pageCount={pageCount}
                    labels={{
                      previous: t("pagination.previous"),
                      next: t("pagination.next"),
                      page: (n) => t("pagination.page", { page: n }),
                    }}
                  />
                </>
              )}
            </div>

            {view.archivedCount > 0 && !hasActiveFilters ? (
              <p className="text-muted-foreground text-[12px]">
                <Link
                  href="/services?status=archived"
                  className="underline decoration-dotted underline-offset-4"
                >
                  {t("archivedNote", { count: view.archivedCount })}
                </Link>
              </p>
            ) : null}
          </section>
        </>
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
    </div>
  );
}

/** Archived services as registry entries — the `?status=archived` view only. */
async function loadArchivedEntries(): Promise<RegistryEntry[]> {
  const archived = (await listServiceDetails({ includeArchived: true })).filter(
    (detail) => detail.archivedAt !== null,
  );
  if (archived.length === 0) return [];
  const [ctx, tags] = await Promise.all([
    buildServiceOverviewContext(archived),
    listResourceTags(
      "service",
      archived.map((detail) => detail.id),
    ),
  ]);
  const tagsById = groupTagsByResourceId(tags);
  return archived.map((detail) => ({
    overview: buildServiceOverview(detail, ctx),
    state: "archived" as const,
    tags: (tagsById.get(detail.id) ?? []).filter((tag) => tag.scope === "content"),
    // Usage is a live-service question; an archived service serves nothing.
    queries7d: null,
  }));
}

function dedupeOptions(options: { value: string; label: string }[]) {
  const seen = new Map<string, string>();
  for (const option of options) if (!seen.has(option.value)) seen.set(option.value, option.label);
  return [...seen.entries()]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label, "sv"));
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
          <h3 className="text-[15px] font-semibold tracking-[-0.01em]">{detail.name}</h3>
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
          service={detail.name}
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
        <FooterLink
          href={`/services/${detail.slug}/setup`}
          label={t("card.continueBuild")}
          service={detail.name}
        />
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
        <FooterLink
          href={`/services/${detail.slug}`}
          label={t("openService")}
          service={detail.name}
        />
      </div>
    );
  }

  return (
    <div className="border-border-subtle -mx-5 flex items-center justify-between gap-4 border-t px-5 py-3">
      <span className="text-muted-foreground flex items-center gap-1.5 text-[12px]">
        <TrendingUp className="size-3.5" aria-hidden />
        {trackingEnabled ? t("card.queries7d", { count: stats?.total7d ?? 0 }) : t("card.noStats")}
      </span>
      <FooterLink
        href={`/services/${detail.slug}`}
        label={t("openService")}
        service={detail.name}
      />
    </div>
  );
}

function FooterLink({ href, label, service }: { href: string; label: string; service: string }) {
  return (
    // Stretched link: the after-overlay fills the (relative) card, so a click
    // anywhere follows the footer action. Hover anywhere underlines the label
    // (`group-hover`), keeping the affordance and the feedback in one place.
    // The visible label repeats across cards, so the accessible name carries
    // the service — WCAG 2.4.4 (Link Purpose in Context).
    <Link
      href={href}
      aria-label={`${label} — ${service}`}
      className="text-brand inline-flex shrink-0 items-center gap-1 text-[12px] font-semibold underline-offset-4 group-hover:underline after:absolute after:inset-0 after:content-[''] hover:underline"
    >
      {label}
      <ArrowRight className="size-3.5" aria-hidden />
    </Link>
  );
}
