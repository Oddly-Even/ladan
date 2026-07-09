/**
 * Instance-wide chain state — the data behind Översikt's kedjeremsa. Answers
 * "where does the chain källa → kunskapsyta → leverans → verktyg break first?"
 * plus the per-link counts the strip shows once the chain is complete (when it
 * doubles as a health overview instead of onboarding).
 *
 * The dashboard hands over what its own Promise.all already fetched via
 * `preloaded`, so the strip adds only the delivery reads to that page.
 */
import { count } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { completionEndpoint } from "@/lib/db/schema";
import { listCollections } from "@/lib/providers/collections";
import { listApiKeys } from "@/lib/auth/api-keys";
import { countBoundConnections } from "@/lib/grants/target-bindings";
import { listConnections as listOpenWebUiConnections } from "@/lib/openwebui/connection";
import { listConnections as listEneoConnections } from "@/lib/eneo/connection";
import { loadSourceHealthOverview } from "@/lib/health/source-overview";
import type { SourceHealthOverview } from "@/lib/health/source-overview";
import {
  foldDeliveryCounts,
  resolveDeliveryStatuses,
  type DeliveryStatusCounts,
} from "./delivery-status";

export type ChainLinkKey = "sources" | "spaces" | "deliveries" | "tools";

export type InstanceChainState = {
  sources: { count: number; attention: number; running: number };
  /** `indexing` = operator spaces with at least one source running or queued. */
  spaces: { count: number; indexing: number };
  deliveries: DeliveryStatusCounts;
  /** `connections` = configured integrations (OpenWebUI + Eneo), bound or not. */
  tools: { connections: number; chatEndpoints: number; boundConnections: number };
  /** The FIRST broken link, or null when the chain is complete (health mode). */
  firstBroken: ChainLinkKey | null;
};

export async function loadInstanceChainState(preloaded?: {
  sourceHealth?: SourceHealthOverview;
  completionEndpointCount?: number;
}): Promise<InstanceChainState> {
  const [sourceHealth, collections, grants, boundConnections, owui, eneo, chatEndpointCount] =
    await Promise.all([
      preloaded?.sourceHealth ?? loadSourceHealthOverview(),
      listCollections(),
      listApiKeys(),
      countBoundConnections(),
      listOpenWebUiConnections(),
      listEneoConnections(),
      preloaded?.completionEndpointCount ?? countCompletionEndpoints(),
    ]);

  // Same scope as the dashboard's Kunskapsytor KPI: externally managed
  // (Eneo-provisioned) spaces are not part of the operator's own chain.
  const operatorSlugs = new Set(collections.filter((c) => !c.externallyManaged).map((c) => c.slug));
  const indexingSlugs = new Set(
    sourceHealth.all
      .filter(
        (e) =>
          (e.status === "running" || e.status === "queued") && operatorSlugs.has(e.collectionSlug),
      )
      .map((e) => e.collectionSlug),
  );

  const deliveries = foldDeliveryCounts(await resolveDeliveryStatuses(grants));

  const state: Omit<InstanceChainState, "firstBroken"> = {
    sources: {
      count: sourceHealth.counts.all,
      attention: sourceHealth.attention.length,
      running: sourceHealth.counts.running,
    },
    spaces: { count: operatorSlugs.size, indexing: indexingSlugs.size },
    deliveries,
    tools: {
      connections: owui.length + eneo.length,
      chatEndpoints: chatEndpointCount,
      boundConnections,
    },
  };

  return { ...state, firstBroken: firstBrokenLink(state) };
}

/**
 * Walk the chain in product direction and return the first link that stops the
 * flow: no sources → no spaces → no deliveries → deliveries but none live in a
 * tool. Out-of-sync deliveries do NOT break the chain (they still serve, they
 * warn) — the strip renders them as warning tone in health mode instead.
 */
function firstBrokenLink(state: Omit<InstanceChainState, "firstBroken">): ChainLinkKey | null {
  if (state.sources.count === 0) return "sources";
  if (state.spaces.count === 0) return "spaces";
  if (state.deliveries.total === 0) return "deliveries";
  if (state.deliveries.active + (state.deliveries.outOfSync ?? 0) === 0) return "tools";
  return null;
}

async function countCompletionEndpoints(): Promise<number> {
  const [row] = await db.select({ total: count() }).from(completionEndpoint);
  return row?.total ?? 0;
}
