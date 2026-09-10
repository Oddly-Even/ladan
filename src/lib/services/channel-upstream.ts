/**
 * Reading a channel's destination back, with the cache that makes it safe to do
 * on a page render.
 *
 * The probe is a network call to somebody else's server, so the service page
 * must never block on it: a stored result is served when it is fresh enough,
 * and a stale one is refreshed in the same request but with a short deadline —
 * a slow Eneo degrades to "checked N minutes ago" instead of hanging the page.
 *
 * `unknown` is a real answer, not a default to paper over. A binding that has
 * never been probed says so rather than borrowing `ok`.
 *
 * The reach list (`channel_enablement`) is both input and output here: the
 * probe walks it and keeps each row's `wired` flag current, and the explicit
 * re-check's sweep reconciles `discovered` rows — unrecorded attachments found
 * at the destination — into the same list the operator already reads.
 */
import { eq } from "drizzle-orm";

import type { AuthzContext } from "@/lib/auth/authz-context";
import { db } from "@/lib/db/client";
import { grantTargetBinding } from "@/lib/db/schema";
import { serviceAdapterFor } from "@/lib/integrations/registry";
import {
  mergeDiscoveredIntoState,
  type UpstreamProbe,
  type UpstreamState,
  type UpstreamSweepStats,
  type UpstreamExtraCandidate,
} from "@/lib/integrations/upstream-status";
import type { GrantTargetBinding } from "@/lib/grants/target-bindings";
import { findChannelForGrant } from "@/lib/runtime/resolve";
import {
  adoptEnablement,
  listEnablements,
  removeEnablement,
  setEnablementWired,
  upsertEnablement,
  type ChannelEnablementRow,
} from "./channel-enablements";

/** How long a stored probe counts as current. */
export const UPSTREAM_TTL_MS = 5 * 60 * 1000;

/** Cap on one probe. Past it the cached answer stands and the page still renders. */
export const UPSTREAM_PROBE_TIMEOUT_MS = 6_000;

/**
 * Cap on the extra-attachments sweep. It runs only behind the operator's
 * explicit "check now" (never a render), so it may take real time — every
 * foreign space costs its own read — but not forever.
 */
export const UPSTREAM_SWEEP_TIMEOUT_MS = 20_000;

export type ChannelUpstream = {
  state: UpstreamState;
  detail: string | null;
  checkedAt: Date | null;
  /** True when this render performed the read (rather than serving the cache). */
  fresh: boolean;
  /** How far the last sweep could see, when one has ever run for this binding. */
  sweep: UpstreamSweepStats | null;
};

function stored(binding: GrantTargetBinding, fresh = false): ChannelUpstream {
  return {
    state: binding.upstreamState,
    detail: binding.upstreamDetail,
    checkedAt: binding.upstreamCheckedAt,
    fresh,
    sweep: binding.upstreamExtra ?? null,
  };
}

function isFresh(binding: GrantTargetBinding, now: number): boolean {
  const at = binding.upstreamCheckedAt?.getTime();
  return at !== undefined && now - at < UPSTREAM_TTL_MS;
}

async function persist(
  bindingId: string,
  probe: UpstreamProbe,
  sweep?: UpstreamSweepStats | null,
): Promise<Date> {
  const checkedAt = new Date();
  await db
    .update(grantTargetBinding)
    .set({
      upstreamState: probe.state,
      upstreamDetail: probe.detail ?? null,
      upstreamCheckedAt: checkedAt,
      // Written only when a sweep produced a fresh answer — an omitted value
      // keeps the stored stats untouched.
      ...(sweep !== undefined ? { upstreamExtra: sweep } : {}),
    })
    .where(eq(grantTargetBinding.id, bindingId));
  return checkedAt;
}

async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Fold sweep candidates into the reach list: unrecorded findings become
 * `discovered` rows awaiting the operator's decision, stale `discovered` rows
 * (no longer found) drop off, and `adopted`/`ladan` rows are never touched —
 * an approval or a provisioned surface is not the sweep's to revoke.
 * Returns the rows as they stand afterwards.
 */
async function reconcileDiscovered(
  channelId: string,
  rows: ChannelEnablementRow[],
  candidates: UpstreamExtraCandidate[],
): Promise<ChannelEnablementRow[]> {
  const foundKeys = new Set(candidates.map((c) => `${c.kind}:${c.targetRef}`));
  const rowByKey = new Map(rows.map((row) => [`${row.kind}:${row.targetRef}`, row]));

  for (const candidate of candidates) {
    const existing = rowByKey.get(`${candidate.kind}:${candidate.targetRef}`);
    if (!existing) {
      await upsertEnablement({
        channelId,
        kind: candidate.kind,
        targetRef: candidate.targetRef,
        name: candidate.name,
        origin: "discovered",
        wired: true,
      });
    } else if (existing.origin === "discovered" || existing.origin === "adopted") {
      // Refresh the display name and confirm it is still wired.
      await upsertEnablement({
        channelId,
        kind: existing.kind,
        targetRef: existing.targetRef,
        name: candidate.name ?? existing.name,
        wired: true,
      });
    }
  }
  for (const row of rows) {
    if (row.origin === "discovered" && !foundKeys.has(`${row.kind}:${row.targetRef}`)) {
      await removeEnablement(row.id);
    }
    // An adopted row the sweep no longer finds: the side-attachment was
    // removed at the destination. Keep the row (it holds the approval) but
    // mark it unwired so the list tells the truth.
    if (row.origin === "adopted" && !foundKeys.has(`${row.kind}:${row.targetRef}`)) {
      await setEnablementWired(row.id, false);
    }
  }
  return listEnablements(channelId);
}

/**
 * The channel's upstream status. Serves the cache while fresh; otherwise reads
 * the destination and stores the result. `force` re-reads regardless — the
 * operator's explicit "check now" — and is the ONLY path that also runs the
 * extra-attachments sweep: the sweep enumerates destinations, which a page
 * render can never afford.
 *
 * A probe (or sweep) that does not answer inside its cap yields the cached
 * value rather than a spurious `unreachable` — we did not learn that the host
 * is down, only that it was slower than we were willing to wait.
 */
export async function resolveChannelUpstream(
  authz: AuthzContext,
  binding: GrantTargetBinding,
  opts?: {
    force?: boolean;
    /**
     * Run the extra-attachments sweep too. Defaults to `force` — the explicit
     * "check now" wants the full answer, while a post-remedy refresh (after a
     * re-sync fixed the wiring) only needs the cheap probe so the fault badge
     * clears without paying for a destination enumeration.
     */
    sweep?: boolean;
  },
): Promise<ChannelUpstream> {
  if (!opts?.force && isFresh(binding, Date.now())) return stored(binding);

  const adapter = serviceAdapterFor(binding.targetType);
  if (!adapter) return stored(binding);

  const probe = await withDeadline(
    adapter.probeProvisionedTarget(authz, binding),
    UPSTREAM_PROBE_TIMEOUT_MS,
  );
  if (!probe) return stored(binding);

  const channel = await findChannelForGrant(binding.apiKeyId);
  let rows = channel ? await listEnablements(channel.channelId) : [];

  // Persist the per-row wiring verdicts the probe delivered.
  for (const verdict of probe.rowWiring ?? []) {
    const row = rows.find((entry) => entry.id === verdict.id);
    if (row && row.wired !== verdict.wired) await setEnablementWired(verdict.id, verdict.wired);
  }

  // The sweep only runs from a healthy base — a fault (or refused credential)
  // already needs the operator, and its remedies change what is attached.
  // Failure keeps the stored rows: a sweep that could not run says nothing,
  // so previously discovered (unapproved) reach keeps raising the state.
  let sweepStats: UpstreamSweepStats | null | undefined;
  if (
    (opts?.sweep ?? opts?.force) &&
    (probe.state === "ok" || probe.state === "surface_disabled") &&
    adapter.probeExtraAttachments &&
    channel
  ) {
    // Only ladan-provisioned spaces are exempt from the enumeration — the
    // probe already verifies those. Adopted spaces stay IN the sweep so their
    // wiring flag keeps tracking reality; reconcile matches them by key, so
    // re-finding one never duplicates it as a new discovery.
    const recordedSpaceRefs = rows
      .filter((row) => row.kind === "space" && row.origin === "ladan")
      .map((row) => row.targetRef);
    const sweep = await withDeadline(
      adapter.probeExtraAttachments(authz, binding, recordedSpaceRefs),
      UPSTREAM_SWEEP_TIMEOUT_MS,
    );
    if (sweep) {
      rows = await reconcileDiscovered(channel.channelId, rows, sweep.candidates);
      sweepStats = sweep.stats;
    }
  }

  const discoveredCount = rows.filter((row) => row.origin === "discovered").length;
  const merged: UpstreamProbe = {
    state: mergeDiscoveredIntoState(probe.state, discoveredCount),
    detail: probe.detail,
  };
  const checkedAt = await persist(binding.id, merged, sweepStats);
  return {
    state: merged.state,
    detail: merged.detail ?? null,
    checkedAt,
    fresh: true,
    sweep: sweepStats !== undefined ? sweepStats : (binding.upstreamExtra ?? null),
  };
}

/**
 * Approve discovered reach: promote the given rows to `adopted` and settle the
 * state back to `ok` when nothing discovered remains — without another network
 * read. Only `discovered` rows can be adopted; approving reach nobody observed
 * is a typo, not a decision.
 */
export async function adoptDiscoveredReach(
  binding: GrantTargetBinding,
  channelId: string,
  enablementIds: string[],
  actorRef: string | null,
): Promise<ChannelUpstream> {
  const rows = await listEnablements(channelId);
  const discovered = new Map(
    rows.filter((row) => row.origin === "discovered").map((row) => [row.id, row]),
  );
  const unknown = enablementIds.filter((id) => !discovered.has(id));
  if (unknown.length > 0) {
    throw new Error(`Not a discovered attachment: ${unknown.join(", ")}`);
  }
  for (const id of enablementIds) {
    await adoptEnablement(id, actorRef ?? "?");
  }
  const remaining = (await listEnablements(channelId)).filter(
    (row) => row.origin === "discovered",
  ).length;
  const state =
    binding.upstreamState === "extra_attachments" && remaining === 0 ? "ok" : binding.upstreamState;
  if (state !== binding.upstreamState) {
    await db
      .update(grantTargetBinding)
      .set({ upstreamState: state })
      .where(eq(grantTargetBinding.id, binding.id));
  }
  return {
    state,
    detail: binding.upstreamDetail,
    checkedAt: binding.upstreamCheckedAt,
    fresh: false,
    sweep: binding.upstreamExtra ?? null,
  };
}

/**
 * Status for several bindings at once. Probes run concurrently because they are
 * independent network calls to (potentially) different hosts — serialising them
 * would make a service published to three places three times as slow to render.
 */
export async function resolveChannelUpstreams(
  authz: AuthzContext,
  bindings: GrantTargetBinding[],
  opts?: { force?: boolean },
): Promise<Map<string, ChannelUpstream>> {
  const entries = await Promise.all(
    bindings.map(
      async (binding) =>
        [binding.apiKeyId, await resolveChannelUpstream(authz, binding, opts)] as const,
    ),
  );
  return new Map(entries);
}
