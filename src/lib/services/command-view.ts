/**
 * Service command view — the shared read model behind Översikt (/) and the
 * service registry (/services). One loader assembles every active service's
 * overview + the batched query stats; one pure projection groups and orders
 * them, so the two surfaces can never disagree about lifecycle counts, group
 * membership, or ordering. Attention services are never capped anywhere; the
 * preview caps on Översikt slice AFTER this projection.
 */
import type { ServiceLifecycleState } from "./lifecycle";
import {
  buildServiceOverview,
  buildServiceOverviewContext,
  type ServiceOverview,
} from "./overview";
import { loadServiceQueryStats, type ServiceQueryStats } from "./query-stats";
import { countArchivedServices, listServiceDetails } from "./store";

export type ServiceLifecycleCounts = Record<ServiceLifecycleState, number>;

/** Non-urgent Översikt sections show at most this many services. */
export const OVERVIEW_PREVIEW_CAP = 4;

/** The structural slice the projection needs — tests build only this. */
export type CommandViewService = {
  detail: { id: string; name: string };
  lifecycle: { state: ServiceLifecycleState };
};

export type ServiceCommandProjection<T extends CommandViewService> = {
  total: number;
  counts: ServiceLifecycleCounts;
  /** Every `attention` service — never capped, by name. */
  attention: T[];
  /** Drafts, then building, then updating — each group by name. */
  ongoing: T[];
  /** Ready services by trailing-7-day usage descending, then name. */
  ready: T[];
  /** The full registry order: attention → draft → building → updating → ready. */
  ordered: T[];
};

export type ServiceCommandView = ServiceCommandProjection<ServiceOverview> & {
  /** null ⇔ the query-tracking opt-in is off (an explicit state, not 0). */
  queryStats: Map<string, ServiceQueryStats> | null;
  archivedCount: number;
};

const GROUP_ORDER: ServiceLifecycleState[] = [
  "attention",
  "draft",
  "building",
  "updating",
  "ready",
];

export function projectServiceCommandView<T extends CommandViewService>(
  overviews: T[],
  queryStats: Map<string, ServiceQueryStats> | null,
): ServiceCommandProjection<T> {
  const byState = new Map<ServiceLifecycleState, T[]>(GROUP_ORDER.map((s) => [s, []]));
  for (const overview of overviews) byState.get(overview.lifecycle.state)!.push(overview);

  const byName = (a: T, b: T) => a.detail.name.localeCompare(b.detail.name, "sv");
  for (const group of byState.values()) group.sort(byName);

  const usage = (o: T) => queryStats?.get(o.detail.id)?.total7d ?? 0;
  const ready = byState.get("ready")!;
  ready.sort((a, b) => usage(b) - usage(a) || byName(a, b));

  const counts = Object.fromEntries(
    GROUP_ORDER.map((s) => [s, byState.get(s)!.length]),
  ) as ServiceLifecycleCounts;
  const ongoing = [
    ...byState.get("draft")!,
    ...byState.get("building")!,
    ...byState.get("updating")!,
  ];

  return {
    total: overviews.length,
    counts,
    attention: byState.get("attention")!,
    ongoing,
    ready,
    ordered: [...byState.get("attention")!, ...ongoing, ...ready],
  };
}

/**
 * The one row action a projected service gets. Viewers always land on the
 * read-only service page — never the setup builder or a fixing flow. Editors
 * resume drafts in the builder and jump straight to an attention service's
 * fix when the issue copy carries one.
 */
export function serviceRowHref(
  service: { detail: { slug: string }; lifecycle: { state: ServiceLifecycleState } },
  opts: { canEdit: boolean; issueHref?: string | null },
): string {
  const open = `/services/${service.detail.slug}`;
  if (!opts.canEdit) return open;
  if (service.lifecycle.state === "draft") return `${open}/setup`;
  if (service.lifecycle.state === "attention" && opts.issueHref) return opts.issueHref;
  return open;
}

export async function loadServiceCommandView(): Promise<ServiceCommandView> {
  // Batched throughout: every active service is hydrated in a constant number
  // of queries, the shared overview context resolves once, and the lifecycle
  // fold then runs in memory. The old shape called `loadServiceOverview(slug)`
  // per service, and each of those independently re-scanned source health, the
  // integration registry, and the provisioning context — O(services × instance).
  const [details, archivedCount] = await Promise.all([
    listServiceDetails(),
    countArchivedServices(),
  ]);
  const ctx = await buildServiceOverviewContext(details);
  const overviews = details.map((detail) => buildServiceOverview(detail, ctx));
  const queryStats = await loadServiceQueryStats(
    overviews.map((o) => ({
      serviceId: o.detail.id,
      apiKeyIds: o.detail.channels.map((c) => c.apiKeyId),
    })),
  );
  return {
    ...projectServiceCommandView(overviews, queryStats),
    queryStats,
    archivedCount,
  };
}
