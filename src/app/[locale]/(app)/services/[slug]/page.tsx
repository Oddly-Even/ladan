import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { ArrowRight, Library, MessagesSquare, Plug } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { authorize } from "@/lib/auth/authz";
import { listCollections } from "@/lib/providers/collections";
import { listApiKeys } from "@/lib/auth/api-keys";
import { loadServiceOverview, type ServiceOverview } from "@/lib/services/overview";
import { listAllChannelGrantIds, loadServiceBySlug } from "@/lib/services/store";
import type { ServiceReadinessIssue } from "@/lib/services/readiness";
import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { CopyRow } from "@/components/ui/copy-row";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { ChannelIcon, channelLine } from "../_components/channel-meta";
import { ServiceManageActions } from "./_components/service-manage-actions";
import {
  AddServiceCollectionDialog,
  DetachCollectionButton,
  SetPrimaryButton,
} from "./_components/service-knowledge-actions";
import { DetachChannelButton } from "./_components/service-channel-actions";
import { AddChannelDialog, type EligibleGrant } from "./_components/add-channel-dialog";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const [t, service] = await Promise.all([getTranslations("Services"), loadServiceBySlug(slug)]);
  return { title: `${service?.name ?? slug} – ${t("metaTitle")}` };
}

const READINESS_TONE: Record<ServiceOverview["readiness"]["state"], StatusTone> = {
  ready: "positive",
  attention: "warning",
  incomplete: "neutral",
};

/**
 * /services/[slug] — one service, operator-first: what it is (header), what
 * needs doing (Åtgärder), what it knows (Kunskap), where it is available
 * (Kanaler, incl. attaching a channel in place), and how a client connects
 * (Anslutning — endpoint URLs + per-channel capabilities). Every warning links
 * to the control-plane page that resolves it.
 */
export default async function ServiceDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { ability } = await authorize();
  if (!ability.can("read", "Service")) redirect("/");
  const canManage = ability.can("update", "Service");
  const canManageChannels = canManage && ability.can("manage", "ApiKey");

  const [t, tDelivery, tApiKeys, overview, allCollections] = await Promise.all([
    getTranslations("Services"),
    getTranslations("DeliveryState"),
    getTranslations("ApiKeys"),
    loadServiceOverview(slug),
    listCollections(),
  ]);
  if (!overview) notFound();
  const { detail, channels, sourceAttention, readiness, endpoints } = overview;

  const attachedIds = new Set(detail.collections.map((c) => c.collectionId));
  const attachable = allCollections
    .filter((c) => !attachedIds.has(c.id))
    .map((c) => ({ id: c.id, name: c.name }));
  const attentionByCollection = new Map(sourceAttention.map((s) => [s.collectionId, s.count]));

  // Grants the add-channel dialog may attach: active, not already a channel of
  // any service, ceiling within this service's knowledge (or unrestricted,
  // which the dialog gates behind the explicit-approval checkbox). Only
  // computed for admins — the dialog is theirs alone.
  let eligibleGrants: EligibleGrant[] = [];
  if (canManageChannels) {
    const [grants, channelGrantIds] = await Promise.all([listApiKeys(), listAllChannelGrantIds()]);
    const taken = new Set(channelGrantIds);
    eligibleGrants = grants
      .filter(
        (g) =>
          g.revokedAt === null &&
          !taken.has(g.id) &&
          (g.collectionIds.length === 0 || g.collectionIds.every((id) => attachedIds.has(id))),
      )
      .map((g) => ({
        id: g.id,
        name: g.name,
        groupLabel: g.groupLabel,
        unrestricted: g.collectionIds.length === 0,
      }));
  }

  return (
    <div className="grid gap-8">
      <PageHeader
        backHref="/services"
        backLabel={t("title")}
        eyebrow={t("detail.eyebrow")}
        title={
          <span className="inline-flex flex-wrap items-center gap-2.5">
            {detail.name}
            <StatusBadge tone={READINESS_TONE[readiness.state]}>
              {t(`detail.readiness.${readiness.state}`)}
            </StatusBadge>
            {detail.archivedAt ? (
              <StatusBadge tone="neutral" indicator="none">
                {t("detail.archivedBadge")}
              </StatusBadge>
            ) : null}
          </span>
        }
        subtitle={
          detail.audience
            ? `${detail.purpose} · ${t("detail.audienceLine", { audience: detail.audience })}`
            : detail.purpose
        }
        action={
          canManage ? (
            <ServiceManageActions slug={detail.slug} archived={detail.archivedAt !== null} />
          ) : undefined
        }
      />

      {readiness.issues.length > 0 ? (
        <section aria-labelledby="service-issues-title" className="grid gap-3">
          <h2 id="service-issues-title" className="text-[16px] font-semibold">
            {t("detail.issuesTitle")}
          </h2>
          <Card className="divide-border-subtle grid divide-y px-0 py-0">
            {readiness.issues.map((issue, i) => (
              <IssueRow key={i} issue={issue} detail={detail} t={t} />
            ))}
          </Card>
        </section>
      ) : null}

      <section aria-labelledby="service-knowledge-title" className="grid gap-3">
        <div className="flex items-end justify-between gap-4">
          <div className="grid gap-0.5">
            <h2 id="service-knowledge-title" className="text-[16px] font-semibold">
              {t("detail.knowledgeTitle")}
            </h2>
            <p className="text-muted-foreground text-[12.5px]">{t("detail.knowledgeLede")}</p>
          </div>
          {canManage ? (
            <AddServiceCollectionDialog slug={detail.slug} available={attachable} />
          ) : null}
        </div>
        {detail.collections.length === 0 ? (
          <Card className="px-5 py-6">
            <EmptyState
              size="sm"
              icon={<Library className="size-4" strokeWidth={1.75} aria-hidden />}
              title={t("detail.noKnowledgeTitle")}
              description={t("detail.noKnowledgeBody")}
            />
          </Card>
        ) : (
          <Card className="divide-border-subtle grid divide-y px-0 py-0">
            {detail.collections.map((c) => {
              const attention = attentionByCollection.get(c.collectionId) ?? 0;
              return (
                <div
                  key={c.collectionId}
                  className="flex items-center justify-between gap-4 px-5 py-3"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Link
                      href={`/collections/${c.slug}`}
                      className="truncate text-[13.5px] font-medium underline-offset-4 hover:underline"
                    >
                      {c.name}
                    </Link>
                    {c.role === "primary" ? (
                      <StatusBadge tone="neutral" indicator="none">
                        {t("detail.primaryBadge")}
                      </StatusBadge>
                    ) : null}
                    {attention > 0 ? (
                      <StatusBadge tone="warning">
                        {t("detail.sourceAttentionBadge", { count: attention })}
                      </StatusBadge>
                    ) : null}
                  </div>
                  {canManage ? (
                    <div className="flex shrink-0 items-center gap-1">
                      {c.role !== "primary" ? (
                        <SetPrimaryButton slug={detail.slug} collectionId={c.collectionId} />
                      ) : null}
                      <DetachCollectionButton
                        slug={detail.slug}
                        collectionId={c.collectionId}
                        collectionName={c.name}
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </Card>
        )}
      </section>

      <section aria-labelledby="service-channels-title" className="grid gap-3">
        <div className="flex items-end justify-between gap-4">
          <div className="grid gap-0.5">
            <h2 id="service-channels-title" className="text-[16px] font-semibold">
              {t("detail.channelsTitle")}
            </h2>
            <p className="text-muted-foreground text-[12.5px]">{t("detail.channelsLede")}</p>
          </div>
          {canManageChannels ? (
            <AddChannelDialog
              slug={detail.slug}
              serviceName={detail.name}
              knowledgeCollectionIds={detail.collections.map((c) => c.collectionId)}
              eligibleGrants={eligibleGrants}
            />
          ) : null}
        </div>
        {channels.length === 0 ? (
          <Card className="px-5 py-6">
            <EmptyState
              size="sm"
              icon={<MessagesSquare className="size-4" strokeWidth={1.75} aria-hidden />}
              title={t("detail.noChannelsTitle")}
              description={t("detail.noChannelsBody")}
              secondaryAction={
                <Link
                  href="/integrations"
                  className="text-brand inline-flex items-center gap-1 text-[13px] font-medium underline-offset-4 hover:underline"
                >
                  {t("detail.noChannelsCta")}
                  <ArrowRight className="size-3.5" aria-hidden />
                </Link>
              }
            />
          </Card>
        ) : (
          <ul className="grid gap-3">
            {channels.map((channel) => (
              <li key={channel.id}>
                <Card className="grid gap-3 px-5 py-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex min-w-0 items-center gap-3.5">
                      <div className="bg-surface-2 border-border-subtle flex size-9 shrink-0 items-center justify-center rounded-lg border">
                        <ChannelIcon channel={channel.channel} />
                      </div>
                      <div className="grid min-w-0 gap-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-medium tracking-[-0.005em]">
                            {channel.label}
                          </span>
                          {channel.grantRevoked ? (
                            <StatusBadge tone="negative">{t("detail.revokedBadge")}</StatusBadge>
                          ) : channel.channel?.type === "mcp" ? (
                            <StatusBadge tone="positive">{t("state.inUse")}</StatusBadge>
                          ) : channel.deliveryState ? (
                            <StatusBadge
                              tone={
                                channel.deliveryState === "active"
                                  ? "positive"
                                  : channel.deliveryState === "outOfSync"
                                    ? "warning"
                                    : "neutral"
                              }
                            >
                              {tDelivery(channel.deliveryState)}
                            </StatusBadge>
                          ) : null}
                          {channel.unrestricted && !channel.grantRevoked ? (
                            <StatusBadge tone="warning">{t("unrestricted")}</StatusBadge>
                          ) : null}
                        </div>
                        <p className="text-muted-foreground truncate text-[12.5px]">
                          {channelLine(channel.channel, t)}
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      {canManageChannels ? (
                        <DetachChannelButton
                          slug={detail.slug}
                          apiKeyId={channel.apiKeyId}
                          channelLabel={channel.label}
                        />
                      ) : null}
                      <Link
                        href={`/api-keys/${channel.apiKeyId}`}
                        className="text-brand inline-flex items-center gap-1 text-[13px] font-medium underline-offset-4 hover:underline"
                      >
                        {t("openGrant")}
                        <ArrowRight className="size-3.5" aria-hidden />
                      </Link>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-muted-foreground text-[11px] font-medium tracking-[0.04em] uppercase">
                      {t("detail.capabilitiesLabel")}
                    </span>
                    {channel.capabilities === null ? (
                      <span className="bg-surface-2 border-border-subtle rounded-full border px-2.5 py-0.5 text-[12px] font-medium">
                        {t("detail.allCapabilities")}
                      </span>
                    ) : (
                      channel.capabilities.map((cap) => (
                        <span
                          key={cap}
                          className="bg-surface-2 border-border-subtle rounded-full border px-2.5 py-0.5 text-[12px] font-medium"
                        >
                          {tApiKeys(`scope.capabilityShort.${cap}`)}
                        </span>
                      ))
                    )}
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="service-connection-title" className="grid gap-3">
        <div className="grid gap-0.5">
          <h2 id="service-connection-title" className="text-[16px] font-semibold">
            {t("detail.connectionTitle")}
          </h2>
          <p className="text-muted-foreground text-[12.5px]">{t("detail.connectionLede")}</p>
        </div>
        {endpoints.length === 0 ? (
          <Card className="px-5 py-6">
            <EmptyState
              size="sm"
              icon={<Plug className="size-4" strokeWidth={1.75} aria-hidden />}
              title={t("detail.noEndpointsTitle")}
              description={t("detail.noEndpointsBody")}
            />
          </Card>
        ) : (
          <Card className="grid gap-3 px-5 py-4">
            {endpoints.map((e) => (
              <CopyRow
                key={e.slug}
                label={e.name}
                value={e.mcpUrl}
                copyAria={t("detail.copyEndpointAria", { name: e.name })}
              />
            ))}
            <p className="text-muted-foreground text-[12.5px]">{t("detail.connectionHint")}</p>
          </Card>
        )}
        <div className="flex flex-wrap gap-x-5 gap-y-1.5">
          {(
            [
              ["/api-keys", "technicalGrants"],
              ["/mcp-servers", "technicalEndpoints"],
              ["/completion-endpoints", "technicalChat"],
              ["/integrations", "technicalIntegrations"],
            ] as const
          ).map(([href, key]) => (
            <Link
              key={href}
              href={href}
              className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-[12.5px] underline-offset-4 hover:underline"
            >
              {t(`detail.${key}`)}
              <ArrowRight className="size-3" aria-hidden />
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}

/** One actionable row per readiness issue — concrete copy + the fixing link. */
function IssueRow({
  issue,
  detail,
  t,
}: {
  issue: ServiceReadinessIssue;
  detail: ServiceOverview["detail"];
  t: Awaited<ReturnType<typeof getTranslations<"Services">>>;
}) {
  const { text, href, linkLabel } = issueContent(issue, detail, t);
  return (
    <div className="flex items-center justify-between gap-4 px-5 py-3">
      <div className="flex min-w-0 items-start gap-2">
        <span aria-hidden className="bg-warning mt-1.5 size-1.5 shrink-0 rounded-full" />
        <p className="text-[13px]">{text}</p>
      </div>
      {href ? (
        <Link
          href={href}
          className="text-brand inline-flex shrink-0 items-center gap-1 text-[12.5px] font-medium underline-offset-4 hover:underline"
        >
          {linkLabel}
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      ) : null}
    </div>
  );
}

function issueContent(
  issue: ServiceReadinessIssue,
  detail: ServiceOverview["detail"],
  t: Awaited<ReturnType<typeof getTranslations<"Services">>>,
): { text: string; href: string | null; linkLabel: string } {
  switch (issue.kind) {
    case "noKnowledge":
      return {
        text: t("detail.issue.noKnowledge"),
        // The fix lives on THIS page (Koppla kunskapsyta) — no away-link.
        href: null,
        linkLabel: "",
      };
    case "noChannel":
      return {
        text: t("detail.issue.noChannel"),
        // Same: the Kanaler section's "Lägg till kanal" is the fix.
        href: null,
        linkLabel: "",
      };
    case "channelOutOfSync":
      return {
        text: t("detail.issue.channelOutOfSync", { label: issue.channelLabel }),
        href: `/api-keys/${issue.apiKeyId}`,
        linkLabel: t("detail.issue.grantLink"),
      };
    case "channelWaiting":
      return {
        text: t("detail.issue.channelWaiting", { label: issue.channelLabel }),
        href: `/api-keys/${issue.apiKeyId}`,
        linkLabel: t("detail.issue.grantLink"),
      };
    case "channelRevoked":
      return {
        text: t("detail.issue.channelRevoked", { label: issue.channelLabel }),
        href: `/api-keys/${issue.apiKeyId}`,
        linkLabel: t("detail.issue.grantLink"),
      };
    case "channelScopeExceeded":
      return {
        text: t("detail.issue.channelScopeExceeded", {
          label: issue.channelLabel,
          count: issue.outside,
        }),
        href: `/api-keys/${issue.apiKeyId}?tab=access`,
        linkLabel: t("detail.issue.grantLink"),
      };
    case "sourceAttention": {
      const collection = detail.collections.find((c) => c.collectionId === issue.collectionId);
      return {
        text: t("detail.issue.sourceAttention", {
          collection: collection?.name ?? issue.collectionId,
          count: issue.count,
        }),
        href: collection ? `/collections/${collection.slug}` : "/sources",
        linkLabel: t("detail.issue.collectionLink"),
      };
    }
  }
}
