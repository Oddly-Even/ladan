/**
 * Shared readiness-issue copy — one switch that turns a `ServiceReadinessIssue`
 * into operator-facing text plus the fixing link, used by both the service
 * page's checklist and the list card's warning footer so the two surfaces can
 * never describe the same problem differently.
 */
import type { getTranslations } from "next-intl/server";
import type { ServiceReadinessIssue } from "@/lib/services/readiness";
import type { ServiceOverview } from "@/lib/services/overview";

type ServicesT = Awaited<ReturnType<typeof getTranslations<"Services">>>;

export type IssueContent = { text: string; href: string | null; linkLabel: string };

/** Blocking-first severity order — drives `topIssue` and the next-step card. */
const ISSUE_PRIORITY: ServiceReadinessIssue["kind"][] = [
  "noKnowledge",
  "noChannel",
  "channelRevoked",
  "channelOutOfSync",
  "channelWaiting",
  "channelScopeExceeded",
  "channelScopeMissing",
  "channelUnrestricted",
  "sourceAttention",
];

/** The single most urgent issue, or null when the service is clean. */
export function topIssue(issues: ServiceReadinessIssue[]): ServiceReadinessIssue | null {
  let best: ServiceReadinessIssue | null = null;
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
  issue: ServiceReadinessIssue,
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
    case "channelScopeMissing":
      return {
        text: t("detail.issue.channelScopeMissing", {
          label: issue.channelLabel,
          count: issue.missing,
        }),
        href: `/api-keys/${issue.apiKeyId}?tab=access`,
        linkLabel: t("detail.issue.grantLink"),
      };
    case "channelUnrestricted":
      return {
        text: t("detail.issue.channelUnrestricted", { label: issue.channelLabel }),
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

/**
 * Short copy for the list card's warning footer — one line + one concrete
 * action. Blocking kinds link to the service page (the draft footer normally
 * covers them, but the switch stays exhaustive).
 */
export function cardIssueContent(
  issue: ServiceReadinessIssue,
  detail: ServiceOverview["detail"],
  t: ServicesT,
): IssueContent {
  switch (issue.kind) {
    case "noKnowledge":
    case "noChannel":
      return {
        text: t(`card.issue.${issue.kind}`),
        href: `/services/${detail.slug}`,
        linkLabel: t("card.continueBuild"),
      };
    case "channelOutOfSync":
    case "channelWaiting":
    case "channelRevoked":
      return {
        text: t(`card.issue.${issue.kind}`, { label: issue.channelLabel }),
        href: `/api-keys/${issue.apiKeyId}`,
        linkLabel: t("card.issue.grantLink"),
      };
    case "channelScopeExceeded":
    case "channelScopeMissing":
    case "channelUnrestricted":
      return {
        text: t(`card.issue.${issue.kind}`, { label: issue.channelLabel }),
        href: `/api-keys/${issue.apiKeyId}?tab=access`,
        linkLabel: t("card.issue.grantLink"),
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
