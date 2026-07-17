/**
 * Shared lifecycle-issue copy — one switch that turns a `ServiceLifecycleIssue`
 * into operator-facing text plus the fixing link, used by both the service
 * page's checklist and the list card's warning footer so the two surfaces can
 * never describe the same problem differently.
 */
import type { getTranslations } from "next-intl/server";
import type { StatusTone } from "@/components/ui/status-badge";
import type { ServiceLifecycleIssue, ServiceLifecycleState } from "@/lib/services/lifecycle";
import type { ServiceOverview } from "@/lib/services/overview";

type ServicesT = Awaited<ReturnType<typeof getTranslations<"Services">>>;

export type IssueContent = { text: string; href: string | null; linkLabel: string };

/** Badge tone per lifecycle state — shared by /services and Översikt. */
export const LIFECYCLE_TONE = {
  ready: "positive",
  attention: "warning",
  draft: "neutral",
  building: "neutral",
  updating: "positive",
} satisfies Record<ServiceLifecycleState, StatusTone>;

/** Blocking-first severity order — drives `topIssue` and the next-step card. */
const ISSUE_PRIORITY: ServiceLifecycleIssue["kind"][] = [
  "noKnowledge",
  "noChannel",
  "noDocuments",
  "channelOperationFailed",
  "channelRevoked",
  "migrationUnreviewed",
  "channelOutOfSync",
  "channelWaiting",
  "channelScopeExceeded",
  "channelScopeMissing",
  "channelUnrestricted",
  "channelCapabilityMismatch",
  "channelModeMismatch",
  "documentsFailed",
  "sourceAttention",
];

/** The single most urgent issue, or null when the service is clean. */
export function topIssue(issues: ServiceLifecycleIssue[]): ServiceLifecycleIssue | null {
  let best: ServiceLifecycleIssue | null = null;
  let bestRank = ISSUE_PRIORITY.length;
  for (const issue of issues) {
    const rank = ISSUE_PRIORITY.indexOf(issue.kind);
    if (rank < bestRank) {
      best = issue;
      bestRank = rank;
    }
  }
  return best;
}

/** Full copy for the detail page (checklist rows, next-step card). */
export function issueContent(
  issue: ServiceLifecycleIssue,
  detail: ServiceOverview["detail"],
  t: ServicesT,
): IssueContent {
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
    case "noDocuments":
      return {
        text: t("detail.issue.noDocuments"),
        // The fix lives on THIS page (add documents to the knowledge section).
        href: null,
        linkLabel: "",
      };
    case "channelOperationFailed":
      return {
        text: t("detail.issue.publishFailed", { label: issue.channelLabel, error: issue.error }),
        // Retry lives on THIS page (channel row).
        href: null,
        linkLabel: "",
      };
    case "documentsFailed":
      return {
        text: t("detail.issue.documentsFailed", { count: issue.count }),
        href: null,
        linkLabel: "",
      };
    case "migrationUnreviewed":
      return {
        text: t("detail.issue.migrationUnreviewed"),
        href: null,
        linkLabel: "",
      };
    case "channelOutOfSync":
      return {
        text: t("detail.issue.channelOutOfSync", { label: issue.channelLabel }),
        href: null,
        linkLabel: "",
      };
    case "channelWaiting":
      return {
        text: t("detail.issue.channelWaiting", { label: issue.channelLabel }),
        href: null,
        linkLabel: "",
      };
    case "channelRevoked":
      return {
        text: t("detail.issue.channelRevoked", { label: issue.channelLabel }),
        href: null,
        linkLabel: "",
      };
    case "channelScopeExceeded":
      return {
        text: t("detail.issue.channelScopeExceeded", {
          label: issue.channelLabel,
          count: issue.outside,
        }),
        href: null,
        linkLabel: "",
      };
    case "channelScopeMissing":
      return {
        text: t("detail.issue.channelScopeMissing", {
          label: issue.channelLabel,
          count: issue.missing,
        }),
        href: null,
        linkLabel: "",
      };
    case "channelUnrestricted":
      return {
        text: t("detail.issue.channelUnrestricted", { label: issue.channelLabel }),
        href: null,
        linkLabel: "",
      };
    case "channelCapabilityMismatch":
      return {
        text: t("detail.issue.channelCapabilityMismatch", { label: issue.channelLabel }),
        href: null,
        linkLabel: "",
      };
    case "channelModeMismatch":
      return {
        text: t("detail.issue.channelModeMismatch", { label: issue.channelLabel }),
        href: null,
        linkLabel: "",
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

/**
 * Short copy for the list card's warning footer — one line + one concrete
 * action. Blocking kinds link to the service page (the draft footer normally
 * covers them, but the switch stays exhaustive).
 */
export function cardIssueContent(
  issue: ServiceLifecycleIssue,
  detail: ServiceOverview["detail"],
  t: ServicesT,
): IssueContent {
  switch (issue.kind) {
    case "noKnowledge":
    case "noChannel":
    case "noDocuments":
      return {
        text: t(`card.issue.${issue.kind}`),
        href: `/services/${detail.slug}/setup`,
        linkLabel: t("card.continueBuild"),
      };
    case "channelOperationFailed":
      return {
        text: t("card.issue.publishFailed", { label: issue.channelLabel }),
        href: `/services/${detail.slug}`,
        linkLabel: t("card.issue.openService"),
      };
    case "documentsFailed":
      return {
        text: t("card.issue.documentsFailed", { count: issue.count }),
        href: `/services/${detail.slug}`,
        linkLabel: t("card.issue.openService"),
      };
    case "migrationUnreviewed":
      return {
        text: t("card.issue.migrationUnreviewed"),
        href: `/services/${detail.slug}`,
        linkLabel: t("card.issue.openService"),
      };
    case "channelOutOfSync":
    case "channelWaiting":
    case "channelRevoked":
      return {
        text: t(`card.issue.${issue.kind}`, { label: issue.channelLabel }),
        href: `/services/${detail.slug}`,
        linkLabel: t("card.issue.openService"),
      };
    case "channelScopeExceeded":
    case "channelScopeMissing":
    case "channelUnrestricted":
    case "channelCapabilityMismatch":
    case "channelModeMismatch":
      return {
        text: t(`card.issue.${issue.kind}`, { label: issue.channelLabel }),
        href: `/services/${detail.slug}`,
        linkLabel: t("card.issue.openService"),
      };
    case "sourceAttention": {
      const collection = detail.collections.find((c) => c.collectionId === issue.collectionId);
      return {
        text: t("card.issue.sourceAttention", {
          collection: collection?.name ?? issue.collectionId,
        }),
        href: collection ? `/collections/${collection.slug}` : "/sources",
        linkLabel: t("card.issue.fixSource"),
      };
    }
  }
}
