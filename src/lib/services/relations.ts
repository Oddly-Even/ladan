/**
 * Service relationship read models — the ONE place technical surfaces resolve
 * "which service does this belong to / affect". Two batched maps cover the
 * whole graph:
 *
 *  - grant → owning service (via `service_channel`, globally 1:1 per grant),
 *  - collection → consuming services (via `service_collection`, many:many).
 *
 * Everything else (sources, endpoints, sessions, costs, evaluations) derives
 * its service context through one of these two joins — callers batch the IDs
 * they already have and look up rows in the returned map. No surface should
 * load a full ServiceDetail per row.
 *
 * Archived services stay in the maps (with `archived: true`) so technical
 * objects never appear ownerless; the UI renders them with a muted treatment.
 */
import { eq, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { service, serviceChannel, serviceCollection } from "@/lib/db/schema";
import type { ServiceChannelMode } from "@/lib/schemas/service";

/** Lightweight pointer to a service — enough to render a chip and a link. */
export type ServiceRef = {
  id: string;
  slug: string;
  name: string;
  archived: boolean;
};

/** A grant's owning service plus the channel it serves through. */
export type ServiceChannelRef = ServiceRef & {
  channelLabel: string;
  mode: ServiceChannelMode;
};

/**
 * Batched grant → owning-service lookup. Grants absent from the map are
 * standalone (not a service channel). One query regardless of input size.
 */
export async function mapServicesByGrantIds(
  grantIds: readonly string[],
): Promise<Map<string, ServiceChannelRef>> {
  const ids = [...new Set(grantIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      apiKeyId: serviceChannel.apiKeyId,
      channelLabel: serviceChannel.label,
      mode: serviceChannel.mode,
      id: service.id,
      slug: service.slug,
      name: service.name,
      archivedAt: service.archivedAt,
    })
    .from(serviceChannel)
    .innerJoin(service, eq(service.id, serviceChannel.serviceId))
    .where(inArray(serviceChannel.apiKeyId, ids));
  return new Map(
    rows.map((row) => [
      row.apiKeyId,
      {
        id: row.id,
        slug: row.slug,
        name: row.name,
        archived: row.archivedAt !== null,
        channelLabel: row.channelLabel,
        mode: row.mode,
      },
    ]),
  );
}

/**
 * Batched collection → consuming-services lookup. Collections absent from the
 * map are not attached to any service. Services are deduplicated per
 * collection and sorted by name for stable chip rendering.
 */
export async function mapServicesByCollectionIds(
  collectionIds: readonly string[],
): Promise<Map<string, ServiceRef[]>> {
  const ids = [...new Set(collectionIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      collectionId: serviceCollection.collectionId,
      id: service.id,
      slug: service.slug,
      name: service.name,
      archivedAt: service.archivedAt,
    })
    .from(serviceCollection)
    .innerJoin(service, eq(service.id, serviceCollection.serviceId))
    .where(inArray(serviceCollection.collectionId, ids));
  const byCollection = new Map<string, ServiceRef[]>();
  for (const row of rows) {
    const ref: ServiceRef = {
      id: row.id,
      slug: row.slug,
      name: row.name,
      archived: row.archivedAt !== null,
    };
    const list = byCollection.get(row.collectionId);
    if (list) {
      if (!list.some((existing) => existing.id === ref.id)) list.push(ref);
    } else {
      byCollection.set(row.collectionId, [ref]);
    }
  }
  for (const list of byCollection.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name, "sv"));
  }
  return byCollection;
}

/** Distinct services across many collections (impact summaries). */
export function collectAffectedServices(
  map: Map<string, ServiceRef[]>,
  collectionIds: readonly string[],
): ServiceRef[] {
  const seen = new Map<string, ServiceRef>();
  for (const collectionId of collectionIds) {
    for (const ref of map.get(collectionId) ?? []) {
      if (!seen.has(ref.id)) seen.set(ref.id, ref);
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, "sv"));
}

/**
 * Canonical deep links into the service detail page. Evidence and dependency
 * surfaces always link to the section that explains the relationship.
 */
export type ServiceAnchor = "knowledge" | "channels" | "quality";

export function serviceHref(slug: string, anchor?: ServiceAnchor): string {
  return anchor ? `/services/${slug}#${anchor}` : `/services/${slug}`;
}
