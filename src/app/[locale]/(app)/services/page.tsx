import type { Metadata } from "next";
import { ArrowRight, Blocks, TerminalSquare } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";

import { authorize } from "@/lib/auth/authz";
import { loadServiceCandidates } from "@/lib/services/candidates";
import type { ServiceCandidate } from "@/lib/services/candidates";
import { listServices } from "@/lib/services/store";
import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { ChannelIcon, channelLine } from "./_components/channel-meta";
import { AdoptServiceDialog } from "./_components/adopt-service-dialog";
import { NewServiceDialog } from "./_components/new-service-dialog";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Services");
  return { title: t("metaTitle") };
}

/**
 * /services — the operator-outcome lens ("Tjänster"). Persistent services
 * render first; below them the CANDIDATE projection re-groups the not-yet-
 * adopted control plane (a served grant + its knowledge + its channel) so the
 * operator can take candidates over one by one. Candidates mutate nothing;
 * every card links to the control-plane page that owns the underlying object.
 */
export default async function ServicesPage() {
  const { ability } = await authorize();
  if (!ability.can("read", "Service")) redirect("/");
  const canCreate = ability.can("create", "Service");
  // Adopting attaches a channel, which additionally needs the ApiKey plane.
  const canAdopt = canCreate && ability.can("manage", "ApiKey");

  const [t, tDelivery, services, projection] = await Promise.all([
    getTranslations("Services"),
    getTranslations("DeliveryState"),
    listServices(),
    loadServiceCandidates(),
  ]);
  const { candidates, technicalAccess } = projection;
  const activeServices = services.filter((s) => s.archivedAt === null);
  const archivedServices = services.filter((s) => s.archivedAt !== null);

  if (services.length === 0 && candidates.length === 0 && technicalAccess.length === 0) {
    return (
      <div className="grid gap-6">
        <PageHeader
          title={t("title")}
          subtitle={t("subtitle")}
          action={canCreate ? <NewServiceDialog /> : undefined}
        />
        <EmptyState
          icon={<Blocks className="size-5" strokeWidth={1.75} aria-hidden />}
          title={t("emptyTitle")}
          description={t("emptyBody")}
          primaryAction={
            <Link
              href="/collections"
              className="bg-primary text-primary-foreground inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px] font-semibold"
            >
              {t("emptyCta")}
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="grid gap-8">
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={canCreate ? <NewServiceDialog /> : undefined}
      />

      {activeServices.length > 0 ? (
        <section aria-labelledby="services-title" className="grid gap-3">
          <h2 id="services-title" className="sr-only">
            {t("title")}
          </h2>
          <ul className="grid gap-3">
            {activeServices.map((s) => (
              <li key={s.id}>
                <Card className="flex-row items-center justify-between gap-4 px-5 py-4">
                  <div className="flex min-w-0 items-center gap-3.5">
                    <div className="bg-surface-2 border-border-subtle flex size-9 shrink-0 items-center justify-center rounded-lg border">
                      <Blocks
                        className="text-muted-foreground size-4"
                        strokeWidth={1.75}
                        aria-hidden
                      />
                    </div>
                    <div className="grid min-w-0 gap-0.5">
                      <span className="text-[14px] font-medium tracking-[-0.005em]">{s.name}</span>
                      <p className="text-muted-foreground truncate text-[12.5px]">{s.purpose}</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <span className="text-muted-foreground text-[12px] tabular-nums">
                      {t("serviceCounts", {
                        collections: s.collectionCount,
                        channels: s.channelCount,
                      })}
                    </span>
                    <Link
                      href={`/services/${s.slug}`}
                      className="text-brand inline-flex items-center gap-1 text-[13px] font-medium underline-offset-4 hover:underline"
                    >
                      {t("openService")}
                      <ArrowRight className="size-3.5" aria-hidden />
                    </Link>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
          {archivedServices.length > 0 ? (
            <p className="text-muted-foreground text-[12.5px]">
              {t("archivedNote", { count: archivedServices.length })}
            </p>
          ) : null}
        </section>
      ) : null}

      {candidates.length > 0 ? (
        <section aria-labelledby="service-candidates-title" className="grid gap-3">
          <div className="grid gap-0.5">
            <h2 id="service-candidates-title" className="text-[16px] font-semibold">
              {t("candidatesTitle")}
            </h2>
            <p className="text-muted-foreground text-[12.5px]">{t("candidatesLede")}</p>
          </div>
          <ul className="grid gap-3">
            {candidates.map((candidate) => (
              <li key={candidate.apiKeyId}>
                <CandidateCard
                  candidate={candidate}
                  canAdopt={canAdopt}
                  t={t}
                  stateLabel={
                    candidate.channel.type === "mcp" ? t("state.inUse") : tDelivery(candidate.state)
                  }
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {technicalAccess.length > 0 ? (
        <section aria-labelledby="technical-access-title" className="grid gap-3">
          <div className="grid gap-0.5">
            <h2 id="technical-access-title" className="text-[16px] font-semibold">
              {t("technicalTitle")}
            </h2>
            <p className="text-muted-foreground text-[12.5px]">{t("technicalLede")}</p>
          </div>
          <Card className="divide-border-subtle grid divide-y px-0 py-0">
            {technicalAccess.map((entry) => (
              <div
                key={entry.apiKeyId}
                className="flex items-center justify-between gap-4 px-5 py-3"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <TerminalSquare
                    className="text-muted-foreground size-4 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden
                  />
                  <span className="truncate text-[13.5px] font-medium">{entry.name}</span>
                  {entry.groupLabel ? (
                    <span className="text-muted-foreground truncate text-[12px]">
                      {entry.groupLabel}
                    </span>
                  ) : null}
                  <StatusBadge tone="neutral" indicator="none">
                    {t("neverUsed")}
                  </StatusBadge>
                </div>
                <Link
                  href={`/api-keys/${entry.apiKeyId}`}
                  className="text-brand inline-flex shrink-0 items-center gap-1 text-[12.5px] font-medium underline-offset-4 hover:underline"
                >
                  {t("openGrant")}
                  <ArrowRight className="size-3.5" aria-hidden />
                </Link>
              </div>
            ))}
          </Card>
        </section>
      ) : null}
    </div>
  );
}

const STATE_TONE: Record<ServiceCandidate["state"], StatusTone> = {
  active: "positive",
  outOfSync: "warning",
  waiting: "neutral",
};

function CandidateCard({
  candidate,
  canAdopt,
  stateLabel,
  t,
}: {
  candidate: ServiceCandidate;
  canAdopt: boolean;
  stateLabel: string;
  t: Awaited<ReturnType<typeof getTranslations<"Services">>>;
}) {
  const tone: StatusTone =
    candidate.channel.type === "mcp" ? "positive" : STATE_TONE[candidate.state];

  return (
    <Card className="grid gap-3 px-5 py-4">
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3.5">
          <div className="bg-surface-2 border-border-subtle flex size-9 shrink-0 items-center justify-center rounded-lg border">
            <ChannelIcon channel={candidate.channel} />
          </div>
          <div className="grid min-w-0 gap-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[14px] font-medium tracking-[-0.005em]">{candidate.name}</span>
              <StatusBadge tone={tone}>{stateLabel}</StatusBadge>
            </div>
            <p className="text-muted-foreground text-[12.5px]">
              {channelLine(candidate.channel, t)}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {canAdopt ? (
            <AdoptServiceDialog
              apiKeyId={candidate.apiKeyId}
              grantName={candidate.name}
              unrestricted={candidate.unrestricted}
            />
          ) : null}
          <Link
            href={`/api-keys/${candidate.apiKeyId}`}
            className="text-brand inline-flex items-center gap-1 text-[13px] font-medium underline-offset-4 hover:underline"
          >
            {t("openGrant")}
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-muted-foreground text-[11px] font-medium tracking-[0.04em] uppercase">
          {t("knowledgeLabel")}
        </span>
        {candidate.unrestricted ? (
          <StatusBadge tone="warning">{t("unrestricted")}</StatusBadge>
        ) : (
          candidate.collections.map((c) => (
            <Link
              key={c.id}
              href={`/collections/${c.slug}`}
              className="bg-surface-2 border-border-subtle hover:border-border rounded-full border px-2.5 py-0.5 text-[12px] font-medium"
            >
              {c.name}
            </Link>
          ))
        )}
      </div>

      {candidate.needsReview.length > 0 ? (
        <ul className="grid gap-1">
          {candidate.needsReview.map((reason) => (
            <li key={reason} className="text-warning flex items-start gap-1.5 text-[12.5px]">
              <span aria-hidden className="bg-warning mt-1.5 size-1.5 shrink-0 rounded-full" />
              {t(`review.${reason}`)}
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}
