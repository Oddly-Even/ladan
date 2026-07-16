/**
 * Service readiness — the derived (never stored) fold behind the service list
 * and detail page. Answers "is this service actually reaching its users, and
 * if not, what exactly blocks it?" from the same inputs the chain surfaces
 * already resolve: channel delivery states, grant ceilings, and source health.
 *
 * Pure and unit-tested; the loader that assembles the inputs lives with the
 * page. Vocabulary (act-on-worst):
 *
 *  - `incomplete` — the declaration itself has a hole: no knowledge, or no
 *    channel. The service can't serve anyone yet.
 *  - `attention`  — declared and connected, but something drifted: a channel
 *    out of sync / waiting / revoked, a grant reaching outside the service's
 *    knowledge, or failing sources in a declared collection.
 *  - `ready`      — knowledge declared, at least one live channel, no issues.
 */
import type { GrantDeliveryState } from "@/lib/chain/delivery-status";

export type ServiceReadinessState = "ready" | "attention" | "incomplete";

export type ServiceReadinessIssue =
  /** No collections declared. */
  | { kind: "noKnowledge" }
  /** Knowledge indexed but not published anywhere. */
  | { kind: "noChannel" }
  /** The channel's downstream tool serves a stale config — sync from the grant page. */
  | { kind: "channelOutOfSync"; channelLabel: string; apiKeyId: string }
  /** Nothing serves the channel's grant (binding removed / endpoint disabled). */
  | { kind: "channelWaiting"; channelLabel: string; apiKeyId: string }
  /** The channel's grant is revoked — the credential no longer works. */
  | { kind: "channelRevoked"; channelLabel: string; apiKeyId: string }
  /** The grant reaches collections outside the service's declared knowledge. */
  | { kind: "channelScopeExceeded"; channelLabel: string; apiKeyId: string; outside: number }
  /** The grant does not yet reach all knowledge declared by the service. */
  | { kind: "channelScopeMissing"; channelLabel: string; apiKeyId: string; missing: number }
  /** The grant has no collection ceiling, so the service is not authoritative. */
  | { kind: "channelUnrestricted"; channelLabel: string; apiKeyId: string }
  /** A declared collection has sources needing attention. */
  | { kind: "sourceAttention"; collectionId: string; count: number };

/**
 * Non-blocking guidance — surfaced in the checklist and next-step card but
 * NEVER part of the state fold. A service is Redo without a målgrupp.
 */
export type ServiceRecommendation =
  /** No audience declared — insights/evaluations can't be steered per group. */
  { kind: "audienceMissing" };

export type ServiceReadiness = {
  state: ServiceReadinessState;
  issues: ServiceReadinessIssue[];
  recommendations: ServiceRecommendation[];
};

export type ChannelReadinessInput = {
  apiKeyId: string;
  label: string;
  grantRevoked: boolean;
  /** Delivery state for the grant; null when unresolvable (e.g. revoked). */
  deliveryState: GrantDeliveryState | null;
  /** The grant's ceiling; `[]` ⇒ unrestricted. */
  grantCollectionIds: string[];
  /** True when unrestricted reach was explicitly approved at attach time. */
  unrestricted: boolean;
};

export type ServiceReadinessInputs = {
  declaredCollectionIds: string[];
  channels: ChannelReadinessInput[];
  /** Sources needing attention per declared collection id. */
  sourceAttention: { collectionId: string; count: number }[];
  /** Declared audience; empty/null yields the audienceMissing recommendation. */
  audience: string | null;
};

export function resolveServiceReadiness(inputs: ServiceReadinessInputs): ServiceReadiness {
  const issues: ServiceReadinessIssue[] = [];
  const declared = new Set(inputs.declaredCollectionIds);

  if (declared.size === 0) issues.push({ kind: "noKnowledge" });
  if (inputs.channels.length === 0) issues.push({ kind: "noChannel" });

  for (const channel of inputs.channels) {
    if (channel.grantRevoked) {
      issues.push({
        kind: "channelRevoked",
        channelLabel: channel.label,
        apiKeyId: channel.apiKeyId,
      });
      continue;
    }
    if (channel.deliveryState === "outOfSync") {
      issues.push({
        kind: "channelOutOfSync",
        channelLabel: channel.label,
        apiKeyId: channel.apiKeyId,
      });
    }
    if (channel.deliveryState === "waiting") {
      issues.push({
        kind: "channelWaiting",
        channelLabel: channel.label,
        apiKeyId: channel.apiKeyId,
      });
    }
    if (channel.unrestricted) {
      issues.push({
        kind: "channelUnrestricted",
        channelLabel: channel.label,
        apiKeyId: channel.apiKeyId,
      });
    } else {
      const outside = channel.grantCollectionIds.filter((id) => !declared.has(id)).length;
      if (outside > 0) {
        issues.push({
          kind: "channelScopeExceeded",
          channelLabel: channel.label,
          apiKeyId: channel.apiKeyId,
          outside,
        });
      }
      const reached = new Set(channel.grantCollectionIds);
      const missing = [...declared].filter((id) => !reached.has(id)).length;
      if (missing > 0) {
        issues.push({
          kind: "channelScopeMissing",
          channelLabel: channel.label,
          apiKeyId: channel.apiKeyId,
          missing,
        });
      }
    }
  }

  for (const s of inputs.sourceAttention) {
    if (s.count > 0 && declared.has(s.collectionId)) {
      issues.push({ kind: "sourceAttention", collectionId: s.collectionId, count: s.count });
    }
  }

  const recommendations: ServiceRecommendation[] = [];
  if (!inputs.audience?.trim()) recommendations.push({ kind: "audienceMissing" });

  const incomplete = issues.some((i) => i.kind === "noKnowledge" || i.kind === "noChannel");
  return {
    state: incomplete ? "incomplete" : issues.length > 0 ? "attention" : "ready",
    issues,
    recommendations,
  };
}
