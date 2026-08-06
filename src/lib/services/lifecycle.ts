/**
 * Service lifecycle — the derived (never stored) fold behind the service list
 * and detail page. Answers "where in its life is this service, and what
 * exactly needs an operator?" from the same inputs the chain surfaces already
 * resolve (channel delivery states, grant ceilings, source health) plus the
 * document pipeline and the persisted publication intent.
 *
 * Pure and unit-tested; the loader that assembles the inputs lives with the
 * overview read model. Vocabulary:
 *
 *  - `draft`     — the declaration has a hole: no knowledge, no channel, or no
 *                  documents at all. The builder resumes from here.
 *  - `building`  — not yet usable (zero indexed documents) but work is in
 *                  flight: uploads indexing or a publication being provisioned.
 *  - `updating`  — usable and live, but new content is still indexing or a
 *                  destination change is being pushed. Users are unaffected.
 *  - `ready`     — live exact-scope channel, at least one indexed document,
 *                  no pending work, no failures, no drift, no revocation.
 *  - `attention` — something needs an operator: a failed publication, failed
 *                  documents, scope mismatch, drift, a revoked credential, or
 *                  a migrated service awaiting review.
 */
import { requiresCollections } from "@/lib/services/input-paths";
import type { ApiKeySurface } from "@/lib/auth/surfaces";
import type { GrantDeliveryState } from "@/lib/chain/delivery-status";
import type { ServiceChannelMode } from "@/lib/schemas/service";

export type ServiceLifecycleState = "draft" | "building" | "updating" | "ready" | "attention";

export type ServiceLifecycleIssue =
  /** No collections declared. */
  | { kind: "noKnowledge" }
  /** Nothing published anywhere — no channel rows. */
  | { kind: "noChannel" }
  /** Declared and connected but empty: no documents uploaded or ingested yet. */
  | { kind: "noDocuments" }
  /** The last publish attempt failed — visible and retryable, never swallowed. */
  | { kind: "channelOperationFailed"; channelLabel: string; apiKeyId: string; error: string }
  /** Documents in the service's knowledge failed extraction/indexing. */
  | { kind: "documentsFailed"; count: number }
  /** The channel's downstream tool serves a stale config — re-sync it. */
  | { kind: "channelOutOfSync"; channelLabel: string; apiKeyId: string }
  /** A published channel lost its downstream (binding gone / endpoint disabled). */
  | { kind: "channelWaiting"; channelLabel: string; apiKeyId: string }
  /** The channel's grant is revoked — the credential no longer works. */
  | { kind: "channelRevoked"; channelLabel: string; apiKeyId: string }
  /** The grant reaches collections outside the service's declared knowledge. */
  | { kind: "channelScopeExceeded"; channelLabel: string; apiKeyId: string; outside: number }
  /** The grant does not yet reach all knowledge declared by the service. */
  | { kind: "channelScopeMissing"; channelLabel: string; apiKeyId: string; missing: number }
  /** The grant's capability ceiling no longer matches the service's behavior policy. */
  | { kind: "channelCapabilityMismatch"; channelLabel: string; apiKeyId: string }
  /**
   * The grant carries a downstream surface its channel mode does not declare —
   * e.g. a direct-MCP channel's grant was provisioned to an integration behind
   * the service's back. The service is no longer authoritative for where its
   * knowledge is delivered.
   */
  | {
      kind: "channelModeMismatch";
      channelLabel: string;
      apiKeyId: string;
      mode: ServiceChannelMode;
      reason: "surface" | "delivery";
      delivered?: "integration" | "chat";
    }
  /** The grant has no collection ceiling, so the service is not authoritative. */
  | { kind: "channelUnrestricted"; channelLabel: string; apiKeyId: string }
  /** Adopted from a live grant and not yet reviewed by an operator. */
  | { kind: "migrationUnreviewed" }
  /** A declared collection has sources needing attention. */
  | { kind: "sourceAttention"; collectionId: string; count: number };

/**
 * Non-blocking guidance — surfaced in the checklist and next-step card but
 * NEVER part of the state fold. A service is Redo without a syfte or målgrupp.
 */
export type ServiceRecommendation =
  /** No purpose declared — co-managers can't see what the service is for. */
  | { kind: "purposeMissing" }
  /** No audience declared — insights/evaluations can't be steered per group. */
  | { kind: "audienceMissing" };

/** Pipeline progress for the header ("Publicerad · indexerar 3/10"). */
export type ServiceProgress = {
  /** Successfully indexed documents across the declared knowledge. */
  readyDocuments: number;
  /** Uploads still queued or processing. */
  pendingDocuments: number;
  /** Uploads whose ingest failed (retryable per file). */
  failedDocuments: number;
  /** A managed channel whose persisted intent has not been provisioned yet. */
  publishPending: boolean;
};

export type ServiceLifecycle = {
  state: ServiceLifecycleState;
  issues: ServiceLifecycleIssue[];
  recommendations: ServiceRecommendation[];
  progress: ServiceProgress;
};

export type ChannelLifecycleInput = {
  apiKeyId: string;
  label: string;
  mode: ServiceChannelMode;
  grantRevoked: boolean;
  /** Delivery state for the grant; null when unresolvable (e.g. revoked). */
  deliveryState: GrantDeliveryState | null;
  /** The grant's ceiling. `null` ⇒ unrestricted; `[]` ⇒ reaches nothing. */
  grantCollectionIds: string[] | null;
  /** True when unrestricted reach was explicitly approved at attach time. */
  unrestricted: boolean;
  /** The grant's EFFECTIVE capability ceiling (implicit bundle already expanded). */
  grantCapabilities: string[];
  /** Wire surfaces on which this grant can authenticate. */
  grantSurfaces: ApiKeySurface[];
  /** Delivery surfaces the grant actually has downstream (deduped kinds). */
  deliveredKinds: ("integration" | "chat")[];
  /** True when a publication destination is persisted on the channel. */
  hasPublicationTarget: boolean;
  /** The last failed publish attempt's error; null after success. */
  lastOperationError: string | null;
};

export type ServiceLifecycleInputs = {
  declaredCollectionIds: string[];
  /** The behavior/tool bundles the service declares for every channel. */
  capabilityScope: string[];
  channels: ChannelLifecycleInput[];
  /** Sources needing attention per declared collection id. */
  sourceAttention: { collectionId: string; count: number }[];
  /** Declared purpose; empty/null yields the purposeMissing recommendation. */
  purpose: string | null;
  /** Declared audience; empty/null yields the audienceMissing recommendation. */
  audience: string | null;
  /** Document pipeline counts across the declared knowledge. */
  documents: { ready: number; pending: number; failed: number };
  origin: "created" | "migrated";
  /** True once an operator has reviewed a migrated service. */
  migrationReviewed: boolean;
};

/** Issue kinds that mean "an operator must act" (the `attention` tier). */
const ATTENTION_KINDS: ReadonlySet<ServiceLifecycleIssue["kind"]> = new Set([
  "channelOperationFailed",
  "documentsFailed",
  "channelOutOfSync",
  "channelWaiting",
  "channelRevoked",
  "channelScopeExceeded",
  "channelScopeMissing",
  "channelUnrestricted",
  "channelCapabilityMismatch",
  "channelModeMismatch",
  "migrationUnreviewed",
  "sourceAttention",
]);

export function resolveServiceLifecycle(inputs: ServiceLifecycleInputs): ServiceLifecycle {
  const issues: ServiceLifecycleIssue[] = [];
  const declared = new Set(inputs.declaredCollectionIds);
  // A service whose behavior works on what the caller brings (an ephemeral file
  // analysis) has no corpus by design — "no knowledge" is not an issue for it,
  // and neither is "no documents".
  const needsCorpus = requiresCollections(inputs.capabilityScope);

  if (declared.size === 0 && needsCorpus) issues.push({ kind: "noKnowledge" });
  if (inputs.channels.length === 0) issues.push({ kind: "noChannel" });

  let publishPending = false;
  for (const channel of inputs.channels) {
    if (channel.grantRevoked) {
      issues.push({
        kind: "channelRevoked",
        channelLabel: channel.label,
        apiKeyId: channel.apiKeyId,
      });
      continue;
    }
    if (channel.lastOperationError !== null) {
      issues.push({
        kind: "channelOperationFailed",
        channelLabel: channel.label,
        apiKeyId: channel.apiKeyId,
        error: channel.lastOperationError,
      });
    }
    // A managed channel whose persisted intent has no downstream yet and no
    // recorded failure is a publish IN FLIGHT (intent is persisted before the
    // external call), not drift.
    const inFlight =
      channel.mode === "managed_integration" &&
      channel.hasPublicationTarget &&
      channel.lastOperationError === null &&
      channel.deliveryState === "waiting";
    if (inFlight) publishPending = true;

    if (channel.deliveryState === "outOfSync") {
      issues.push({
        kind: "channelOutOfSync",
        channelLabel: channel.label,
        apiKeyId: channel.apiKeyId,
      });
    }
    // `waiting` is an issue only for channels that are SUPPOSED to be pushed
    // somewhere (managed integrations past their in-flight window, and chat
    // endpoints that got disabled). A direct MCP channel is inbound-only —
    // nothing is provisioned, so `waiting` is its normal live state. A failed
    // publish already explains why nothing serves the channel — don't report
    // the same absence twice.
    if (
      channel.deliveryState === "waiting" &&
      channel.mode !== "direct_mcp" &&
      !inFlight &&
      channel.lastOperationError === null
    ) {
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
      const grantIds = channel.grantCollectionIds ?? [];
      const outside = grantIds.filter((id) => !declared.has(id)).length;
      if (outside > 0) {
        issues.push({
          kind: "channelScopeExceeded",
          channelLabel: channel.label,
          apiKeyId: channel.apiKeyId,
          outside,
        });
      }
      const reached = new Set(grantIds);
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
    const scope = new Set(inputs.capabilityScope);
    if (
      channel.grantCapabilities.length !== scope.size ||
      channel.grantCapabilities.some((capability) => !scope.has(capability))
    ) {
      issues.push({
        kind: "channelCapabilityMismatch",
        channelLabel: channel.label,
        apiKeyId: channel.apiKeyId,
      });
    }
    const surfaceCompatible =
      channel.mode === "completion_chat"
        ? channel.grantSurfaces.length === 1 && channel.grantSurfaces[0] === "chat"
        : channel.grantSurfaces.includes("mcp") && !channel.grantSurfaces.includes("chat");
    const incompatibleDelivery = channel.deliveredKinds.find(
      (delivered) =>
        !(
          (channel.mode === "managed_integration" && delivered === "integration") ||
          (channel.mode === "completion_chat" && delivered === "chat")
        ),
    );
    if (!surfaceCompatible || incompatibleDelivery) {
      issues.push({
        kind: "channelModeMismatch",
        channelLabel: channel.label,
        apiKeyId: channel.apiKeyId,
        mode: channel.mode,
        reason: surfaceCompatible ? "delivery" : "surface",
        ...(incompatibleDelivery ? { delivered: incompatibleDelivery } : {}),
      });
    }
  }

  if (inputs.origin === "migrated" && !inputs.migrationReviewed) {
    issues.push({ kind: "migrationUnreviewed" });
  }

  if (inputs.documents.failed > 0) {
    issues.push({ kind: "documentsFailed", count: inputs.documents.failed });
  }

  for (const s of inputs.sourceAttention) {
    if (s.count > 0 && declared.has(s.collectionId)) {
      issues.push({ kind: "sourceAttention", collectionId: s.collectionId, count: s.count });
    }
  }

  const { ready, pending, failed } = inputs.documents;
  if (ready + pending + failed === 0 && needsCorpus) issues.push({ kind: "noDocuments" });

  const recommendations: ServiceRecommendation[] = [];
  if (!inputs.purpose?.trim()) recommendations.push({ kind: "purposeMissing" });
  if (!inputs.audience?.trim()) recommendations.push({ kind: "audienceMissing" });

  const progress: ServiceProgress = {
    readyDocuments: ready,
    pendingDocuments: pending,
    failedDocuments: failed,
    publishPending,
  };

  return { state: foldState(), issues, recommendations, progress };

  function foldState(): ServiceLifecycleState {
    // Declaration holes first: a service that isn't assembled yet is a draft,
    // whatever else is going on — the builder is where its problems surface.
    // A collection-less service (ephemeral file analysis) is fully assembled
    // with zero spaces, so only the channel is load-bearing for it.
    if ((declared.size === 0 && needsCorpus) || inputs.channels.length === 0) return "draft";
    if (issues.some((issue) => ATTENTION_KINDS.has(issue.kind))) return "attention";
    // Indexed-document progress is a corpus notion. A live workbench-only
    // service is serving the moment its channel is up — there is nothing to
    // wait for, so it must not read as an eternally-empty draft.
    if (!needsCorpus) return publishPending ? "updating" : "ready";
    if (ready === 0) {
      // Not usable yet: building while work is in flight, draft when empty.
      return pending > 0 || publishPending ? "building" : "draft";
    }
    if (pending > 0 || publishPending) return "updating";
    return "ready";
  }
}
