/**
 * The registry projection behind /services Zone 2: turn the command view (plus
 * tags) into filtered, sorted, optionally grouped, paginated table rows.
 *
 * Pure and server-side. The lifecycle fold is NOT recomputed here — rows are
 * derived from the same `ServiceOverview` objects the cards use, so the table
 * and the triage zone can never disagree about a service's state.
 */
import type { ResourceTagRow } from "@/lib/resource-tags";
import type { ServiceLifecycleState } from "@/lib/services/lifecycle";
import type { ServiceOverview } from "@/lib/services/overview";
import type { ServiceQueryStats } from "@/lib/services/query-stats";
import { byNumber, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";

export const REGISTRY_PAGE_SIZE = 25;

export const REGISTRY_SORTS = ["nameAsc", "updatedDesc", "queriesDesc"] as const;
export type RegistrySort = (typeof REGISTRY_SORTS)[number];

export const REGISTRY_GROUPINGS = ["none", "status", "tag"] as const;
export type RegistryGrouping = (typeof REGISTRY_GROUPINGS)[number];

/** `archived` is a registry-only pseudo-state — archived rows never get a lifecycle fold. */
export type RegistryState = ServiceLifecycleState | "archived";

export type RegistryEntry = {
  overview: ServiceOverview;
  state: RegistryState;
  tags: ResourceTagRow[];
  queries7d: number | null;
};

export type RegistryFilters = {
  query: string;
  status: RegistryState | "all";
  collections: string[];
  channels: string[];
  tags: string[];
};

/**
 * A channel's facet value: the wire mode for direct MCP, the integration vendor
 * for managed ones. Vendors come from the data, never a hardcoded list — an
 * unconfigured integration must not appear as a filterable option.
 */
export function channelFacetValue(channel: ServiceOverview["channels"][number]): string {
  if (channel.channel?.type === "integration") return `integration:${channel.channel.targetType}`;
  return channel.mode;
}

export function matchesFilters(entry: RegistryEntry, filters: RegistryFilters): boolean {
  const { overview } = entry;
  const { detail } = overview;

  if (filters.status !== "all" && entry.state !== filters.status) return false;

  if (filters.collections.length > 0) {
    const declared = new Set(detail.collections.map((c) => c.collectionId));
    if (!filters.collections.some((id) => declared.has(id))) return false;
  }

  if (filters.channels.length > 0) {
    const present = new Set(overview.channels.map(channelFacetValue));
    if (!filters.channels.some((value) => present.has(value))) return false;
  }

  if (filters.tags.length > 0) {
    const keys = new Set(entry.tags.map((tag) => tag.key));
    if (!filters.tags.some((key) => keys.has(key))) return false;
  }

  const q = filters.query.trim().toLocaleLowerCase("sv");
  if (q === "") return true;
  // Search the three operator-authored fields plus the declared space names —
  // "which service reads socialtjänstens yta" is the question the registry
  // exists to answer, and the space name is where that lives.
  const haystack = [
    detail.name,
    detail.purpose ?? "",
    detail.audience ?? "",
    ...detail.collections.map((c) => c.name),
    ...entry.tags.map((tag) => tag.label),
  ]
    .join(" ")
    .toLocaleLowerCase("sv");
  return haystack.includes(q);
}

const byName = byString<RegistryEntry>((e) => e.overview.detail.name);

function sortOptions(): SortOption<RegistryEntry>[] {
  return [
    { value: "nameAsc", compare: byName },
    {
      value: "updatedDesc",
      compare: thenBy(
        byNumber<RegistryEntry>((e) => e.overview.detail.updatedAt.getTime(), "desc"),
        byName,
      ),
    },
    {
      value: "queriesDesc",
      compare: thenBy(
        byNumber<RegistryEntry>((e) => e.queries7d ?? -1, "desc"),
        byName,
      ),
    },
  ];
}

export function sortEntries(entries: RegistryEntry[], sort: RegistrySort): RegistryEntry[] {
  return sortRows(entries, sortOptions(), sort, "nameAsc");
}

/**
 * Group label for an entry, or null when grouping is off. A service with
 * several tags groups under its first by label — one row belongs to one group,
 * so the count line and the page size stay truthful.
 */
export function groupLabelFor(
  entry: RegistryEntry,
  grouping: RegistryGrouping,
  labels: { status: (state: RegistryState) => string; untagged: string },
): string | null {
  if (grouping === "none") return null;
  if (grouping === "status") return labels.status(entry.state);
  const sorted = [...entry.tags].sort((a, b) => a.label.localeCompare(b.label, "sv"));
  return sorted[0]?.label ?? labels.untagged;
}

/** Stable group ordering: grouped entries keep their sort order inside a group. */
export function orderByGroup(
  entries: RegistryEntry[],
  labelOf: (entry: RegistryEntry) => string | null,
): RegistryEntry[] {
  if (entries.length === 0 || labelOf(entries[0]!) === null) return entries;
  const order: string[] = [];
  const buckets = new Map<string, RegistryEntry[]>();
  for (const entry of entries) {
    const label = labelOf(entry) ?? "";
    const bucket = buckets.get(label);
    if (bucket) bucket.push(entry);
    else {
      buckets.set(label, [entry]);
      order.push(label);
    }
  }
  order.sort((a, b) => a.localeCompare(b, "sv"));
  return order.flatMap((label) => buckets.get(label)!);
}

/** Clamp a requested page into range so `?page=99` lands on the last page, not on nothing. */
export function paginate<T>(
  rows: T[],
  requestedPage: number,
): { page: number; pageCount: number; slice: T[] } {
  const pageCount = Math.max(1, Math.ceil(rows.length / REGISTRY_PAGE_SIZE));
  const page = Math.min(Math.max(1, requestedPage), pageCount);
  const start = (page - 1) * REGISTRY_PAGE_SIZE;
  return { page, pageCount, slice: rows.slice(start, start + REGISTRY_PAGE_SIZE) };
}

export function queriesFor(
  overview: ServiceOverview,
  stats: Map<string, ServiceQueryStats> | null,
): number | null {
  if (stats === null) return null;
  return stats.get(overview.detail.id)?.total7d ?? 0;
}
