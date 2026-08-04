import { ArrowRight, Sparkles, TrendingUp, TriangleAlert } from "lucide-react";
import type { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { serviceRowHref } from "@/lib/services/command-view";
import type { ServiceOverview } from "@/lib/services/overview";
import type { ServiceQueryStats } from "@/lib/services/query-stats";
import { cardIssueContent, LIFECYCLE_TONE, topIssue } from "../services/_components/issue-content";

type OverviewT = Awaited<ReturnType<typeof getTranslations<"Overview">>>;
type ServicesT = Awaited<ReturnType<typeof getTranslations<"Services">>>;

/**
 * One Översikt section of the service ledger — the compact, action-oriented
 * rows that are the page's visual signature. Every row states the service,
 * its lifecycle, the one thing that matters right now (top issue or indexing
 * progress), its query volume, and EXACTLY one action. Issue copy and badge
 * tones come from the same helpers /services uses, so the two surfaces can
 * never describe a service differently.
 */
export function ServiceLedgerSection({
  id,
  heading,
  services,
  queryStats,
  trackingEnabled,
  canEdit,
  overflowCount,
  t,
  tServices,
}: {
  id: string;
  heading: string;
  services: ServiceOverview[];
  queryStats: Map<string, ServiceQueryStats> | null;
  trackingEnabled: boolean;
  canEdit: boolean;
  /** Services beyond the preview cap — renders the "all services" link. */
  overflowCount: number;
  t: OverviewT;
  tServices: ServicesT;
}) {
  if (services.length === 0) return null;
  return (
    <section aria-labelledby={`${id}-title`} className="grid gap-3">
      <h2 id={`${id}-title`} className="text-[16px] font-semibold">
        {heading}
      </h2>
      <Card className="px-0 py-0">
        <ul className="divide-border-subtle grid divide-y">
          {services.map((overview) => (
            <ServiceLedgerRow
              key={overview.detail.id}
              overview={overview}
              stats={queryStats?.get(overview.detail.id) ?? null}
              trackingEnabled={trackingEnabled}
              canEdit={canEdit}
              t={t}
              tServices={tServices}
            />
          ))}
        </ul>
      </Card>
      {overflowCount > 0 ? (
        <Link
          href="/services"
          className="text-muted-foreground hover:text-foreground focus-visible:ring-brand-ring inline-flex items-center gap-1 justify-self-start rounded-sm text-[13px] transition-colors outline-none focus-visible:ring-2"
        >
          {t("viewAll", { count: overflowCount })}
          <ArrowRight className="size-3.5" strokeWidth={1.75} aria-hidden />
        </Link>
      ) : null}
    </section>
  );
}

function ServiceLedgerRow({
  overview,
  stats,
  trackingEnabled,
  canEdit,
  t,
  tServices,
}: {
  overview: ServiceOverview;
  stats: ServiceQueryStats | null;
  trackingEnabled: boolean;
  canEdit: boolean;
  t: OverviewT;
  tServices: ServicesT;
}) {
  const { detail, lifecycle } = overview;
  const state = lifecycle.state;

  const issue = state === "attention" || state === "draft" ? topIssue(lifecycle.issues) : null;
  const issueText = issue ? cardIssueContent(issue, detail, tServices) : null;

  // The row's ONE action: editors resume drafts and jump to the attention
  // fix; viewers always get the safe read-only service page.
  const href = serviceRowHref(overview, { canEdit, issueHref: issueText?.href ?? null });
  const actionLabel = !canEdit
    ? t("row.open")
    : state === "draft"
      ? tServices("card.continueBuild")
      : state === "attention"
        ? (issueText?.linkLabel ?? t("row.open"))
        : t("row.open");

  const { readyDocuments, pendingDocuments, publishPending } = lifecycle.progress;
  const progressText =
    state === "building" || state === "updating"
      ? pendingDocuments > 0
        ? tServices("card.indexing", {
            ready: readyDocuments,
            total: readyDocuments + pendingDocuments,
          })
        : publishPending
          ? t("row.publishing")
          : null
      : null;

  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-3.5">
      <div className="grid min-w-0 flex-1 basis-64 gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold tracking-[-0.01em]">{detail.name}</span>
          <StatusBadge tone={LIFECYCLE_TONE[state]}>
            {tServices(`detail.readiness.${state}`)}
          </StatusBadge>
        </div>
        <p className="text-muted-foreground line-clamp-1 text-[13px]">
          {detail.purpose ?? tServices("detail.meta.noPurpose")}
        </p>
        {issueText ? (
          <p className="flex items-start gap-1.5 text-[13px] leading-snug">
            {state === "attention" ? (
              <TriangleAlert className="text-warning mt-0.5 size-3.5 shrink-0" aria-hidden />
            ) : (
              <Sparkles className="text-muted-foreground mt-0.5 size-3.5 shrink-0" aria-hidden />
            )}
            <span className="min-w-0">{issueText.text}</span>
          </p>
        ) : progressText ? (
          <p className="text-muted-foreground flex items-center gap-1.5 text-[13px]">
            <Sparkles className="size-3.5 shrink-0" aria-hidden />
            {progressText}
          </p>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-5">
        {/* A service that has never had a channel cannot have been asked
         * anything, so "0 frågor senaste 7 d" would be a structurally
         * guaranteed zero — noise, not a measurement. */}
        {trackingEnabled && detail.channels.length > 0 ? (
          <span className="text-muted-foreground inline-flex items-center gap-1.5 text-[12px]">
            <TrendingUp className="size-3.5" aria-hidden />
            {t("row.queries7d", { count: stats?.total7d ?? 0 })}
            {(stats?.zeroHit7d ?? 0) > 0
              ? ` · ${t("row.zeroHit", { count: stats!.zeroHit7d })}`
              : ""}
          </span>
        ) : null}
        {/* A draft's next step is the page's real primary action, so it gets
         * a button rather than the text link the settled states use. */}
        <Link
          href={href}
          className={
            state === "draft"
              ? buttonVariants({ size: "sm" })
              : "text-brand hover:text-brand-strong focus-visible:ring-brand-ring inline-flex shrink-0 items-center gap-1 rounded-sm text-[13px] font-semibold underline-offset-4 outline-none hover:underline focus-visible:ring-2"
          }
        >
          {actionLabel}
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      </div>
    </li>
  );
}
