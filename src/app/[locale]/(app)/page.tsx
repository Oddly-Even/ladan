import type { Metadata } from "next";
import { Blocks } from "lucide-react";
import { getFormatter, getLocale, getNow, getTranslations } from "next-intl/server";

import { authorize } from "@/lib/auth/authz";
import { loadBriefFacts } from "@/lib/brief/facts";
import { resolveBriefMode } from "@/lib/brief/mode";
import { composeBrief } from "@/lib/brief/compose";
import { briefFactsSignature, briefFactsSnapshot } from "@/lib/brief/signature";
import { markBriefPending, readBriefCache, type BriefLocale } from "@/lib/brief/cache";
import { recordBriefVisit } from "@/lib/brief/visits";
import type { BriefEnrichment, BriefI18n } from "@/lib/brief/types";
import { enqueueBriefEnrich } from "@/lib/queue/eval-queue";
import { REPORTING_TIME_ZONE } from "@/lib/usage/period";
import { formatCost } from "@/lib/format";
import { logger } from "@/lib/logger";
import {
  loadServiceCommandView,
  OVERVIEW_PREVIEW_CAP,
  serviceRowHref,
  type ServiceCommandView,
} from "@/lib/services/command-view";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { BriefView } from "./_components/brief/brief-view";
import { ServiceLedgerSection } from "./_components/overview-service-ledger";
import { ServiceCreateActions } from "./services/_components/service-create-actions";

export const dynamic = "force-dynamic";

const log = logger.child({ component: "overview-page" });

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Overview");
  return { title: t("metaTitle") };
}

/**
 * Översikt — the operator command view. Leads with service state and one
 * concrete next action per service; the morning brief is the compact
 * secondary "Sedan sist" section below the ledger. Deterministic on every
 * render: the LLM layer (mode 04's headline + lead-ins) is read from the day
 * cache when its facts signature matches; otherwise the templated text
 * renders NOW and generation is enqueued in the background — the page is
 * never blocked by, and can never break on, the LLM.
 */
export default async function OverviewPage() {
  const auth = await authorize();
  const { ability } = auth;
  const [{ prevVisitAt }, t, tServices, tBrief, format, now, locale, services] = await Promise.all([
    recordBriefVisit(auth.user.id),
    getTranslations("Overview"),
    getTranslations("Services"),
    getTranslations("Brief"),
    getFormatter(),
    getNow(),
    getLocale(),
    ability.can("read", "Service")
      ? loadServiceCommandView()
      : Promise.resolve<ServiceCommandView | null>(null),
  ]);

  // When exactly one service is in flight and nothing else needs the operator,
  // the ledger row above already states its name, lifecycle, and next action —
  // so the brief is told who that service is and drops its own prose rather
  // than restating the same fact in the kunskapsyta vocabulary. It also gives
  // the chain's "skapa åtkomst" step a service-owned destination instead of a
  // bare /api-keys grant outside the aggregate.
  const soleOngoing =
    services !== null &&
    services.ongoing.length === 1 &&
    services.ready.length === 0 &&
    services.attention.length === 0
      ? services.ongoing[0]!
      : null;

  const facts = await loadBriefFacts(ability, {
    prevVisitAt,
    now,
    services: services
      ? {
          total: services.total,
          counts: services.counts,
          soleOngoing: soleOngoing
            ? {
                name: soleOngoing.detail.name,
                // Same resolver the ledger row uses, so the brief and the row
                // can never point the operator at two different places.
                href: serviceRowHref(soleOngoing, {
                  canEdit: ability.can("update", "Service"),
                }),
              }
            : null,
        }
      : null,
  });
  const mode = resolveBriefMode(facts);

  // Mode 04 (non-calm) carries the LLM layer. Cache hit on (day, locale,
  // signature) → render enriched; anything else → claim + enqueue, render
  // templated. Enqueue failures are logged and swallowed — same guarantee.
  let enrichment: BriefEnrichment | null = null;
  if (mode.kind === "operating" && !mode.calm) {
    const briefLocale: BriefLocale = locale === "en" ? "en" : "sv";
    const signature = briefFactsSignature(facts);
    try {
      const cached = await readBriefCache(facts.day, briefLocale);
      if (cached && cached.factsSignature === signature && cached.status === "ready") {
        enrichment = cached.enrichment;
      } else if (!cached || cached.factsSignature !== signature) {
        await markBriefPending(facts.day, briefLocale, signature);
        await enqueueBriefEnrich({
          day: facts.day,
          locale: briefLocale,
          signature,
          snapshot: briefFactsSnapshot(facts),
        });
      }
    } catch (err) {
      log.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "brief enrichment cache unavailable — rendering templated",
      );
    }
  }

  const i18n: BriefI18n = {
    t: (key, values) => tBrief(key, values),
    formatDate: (d) =>
      format.dateTime(d, {
        weekday: "long",
        day: "numeric",
        month: "long",
        timeZone: REPORTING_TIME_ZONE,
      }),
    formatTime: (d) =>
      format.dateTime(d, { hour: "2-digit", minute: "2-digit", timeZone: REPORTING_TIME_ZONE }),
    formatRelative: (d) => format.relativeTime(d, now),
    formatMonth: (d) => format.dateTime(d, { month: "long", timeZone: REPORTING_TIME_ZONE }),
    formatCurrency: (amount, currency) => formatCost(amount, currency, format),
  };

  const model = composeBrief(facts, mode, i18n, enrichment);

  const canCreate = ability.can("create", "Service");
  const canEdit = ability.can("update", "Service");
  const trackingEnabled = services !== null && services.queryStats !== null;

  // On a service-less empty instance the mode-01 brief and the empty state
  // would say the same thing — the empty state IS the journey, so the brief
  // section collapses. Everywhere else "Sedan sist" renders.
  const showBrief = !(services !== null && services.total === 0 && mode.kind === "empty");

  return (
    <div className="grid gap-7">
      <PageHeader
        // The parent grid's gap owns the header→content rhythm here; the
        // primitive's own bottom margin would stack on top of it.
        className="mb-0"
        title={t("title")}
        subtitle={t("subtitle")}
        action={
          canCreate ? (
            // Building a SECOND service is never the primary act while the
            // first one is unfinished — the page's filled button would
            // otherwise outrank the ledger row's "fortsätt bygget".
            <ServiceCreateActions
              variant={
                services !== null && services.total > 0 && services.counts.ready === 0
                  ? "outline"
                  : "default"
              }
            />
          ) : undefined
        }
      />

      {services !== null && services.total === 0 ? (
        <EmptyState
          icon={<Blocks className="size-5" strokeWidth={1.75} aria-hidden />}
          title={t("empty.title")}
          description={t("empty.body")}
          primaryAction={canCreate ? <ServiceCreateActions /> : undefined}
        />
      ) : services !== null ? (
        <>
          <p className="text-fg-2 max-w-[62ch] text-[14px] leading-relaxed">
            {serviceSummary(services, t)}
          </p>

          <ServiceLedgerSection
            id="attention-services"
            heading={t("sections.attention")}
            services={services.attention}
            queryStats={services.queryStats}
            trackingEnabled={trackingEnabled}
            canEdit={canEdit}
            overflowCount={0}
            t={t}
            tServices={tServices}
          />
          <ServiceLedgerSection
            id="ongoing-services"
            heading={t("sections.ongoing")}
            services={services.ongoing.slice(0, OVERVIEW_PREVIEW_CAP)}
            queryStats={services.queryStats}
            trackingEnabled={trackingEnabled}
            canEdit={canEdit}
            overflowCount={Math.max(0, services.ongoing.length - OVERVIEW_PREVIEW_CAP)}
            t={t}
            tServices={tServices}
          />
          <ServiceLedgerSection
            id="ready-services"
            heading={t("sections.ready")}
            services={services.ready.slice(0, OVERVIEW_PREVIEW_CAP)}
            queryStats={services.queryStats}
            trackingEnabled={trackingEnabled}
            canEdit={canEdit}
            overflowCount={Math.max(0, services.ready.length - OVERVIEW_PREVIEW_CAP)}
            t={t}
            tServices={tServices}
          />
        </>
      ) : null}

      {showBrief ? (
        <section
          aria-labelledby="since-last-title"
          className="border-border-subtle grid gap-5 border-t pt-6"
        >
          {/* Same tier as the ledger's section heads: one heading system per
           * page. The mono uppercase eyebrow is a LABEL treatment and is
           * reserved for the dateline stamp inside the brief. */}
          <h2 id="since-last-title" className="text-[16px] font-semibold">
            {t("sections.sinceLast")}
          </h2>
          <BriefView model={model} />
        </section>
      ) : null}
    </div>
  );
}

type OverviewT = Awaited<ReturnType<typeof getTranslations<"Overview">>>;

/** Plain-language conclusion over the lifecycle counts — attention first. */
function serviceSummary(services: ServiceCommandView, t: OverviewT): string {
  const c = services.counts;
  const ongoing = c.draft + c.building + c.updating;
  if (c.attention > 0) return t("summary.attention", { count: c.attention, total: services.total });
  if (ongoing > 0 && c.ready > 0) return t("summary.mixed", { ready: c.ready, ongoing });
  if (ongoing > 0) return t("summary.buildingOnly", { count: ongoing });
  return t("summary.allReady", { count: c.ready });
}
