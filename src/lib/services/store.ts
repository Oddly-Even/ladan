/**
 * Service ("tjänst") persistence — plain queries and row mutations for the
 * `service` / `service_collection` / `service_channel` tables. Validation,
 * RBAC, and audit live in the command layer (`src/lib/commands/services.ts`);
 * this module only touches rows. Channel/collection link rows cascade with the
 * service — deleting a service NEVER deletes grants, collections, or anything
 * downstream.
 */
import { and, asc, count, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { apiKey, collection, service, serviceChannel, serviceCollection } from "@/lib/db/schema";

export type ServiceRow = typeof service.$inferSelect;
export type ServiceCollectionRole = "primary" | "supporting";

export type ServiceListEntry = ServiceRow & {
  collectionCount: number;
  channelCount: number;
};

export type ServiceDetail = ServiceRow & {
  collections: {
    collectionId: string;
    slug: string;
    name: string;
    role: ServiceCollectionRole;
    position: number;
  }[];
  channels: {
    id: string;
    apiKeyId: string;
    label: string;
    grantName: string;
    grantRevoked: boolean;
    createdAt: Date;
  }[];
};

export async function listServices(): Promise<ServiceListEntry[]> {
  const rows = await db.select().from(service).orderBy(asc(service.name));
  if (rows.length === 0) return [];
  const [collectionCounts, channelCounts] = await Promise.all([
    db
      .select({ serviceId: serviceCollection.serviceId, total: count() })
      .from(serviceCollection)
      .groupBy(serviceCollection.serviceId),
    db
      .select({ serviceId: serviceChannel.serviceId, total: count() })
      .from(serviceChannel)
      .groupBy(serviceChannel.serviceId),
  ]);
  const collectionsBy = new Map(collectionCounts.map((r) => [r.serviceId, r.total]));
  const channelsBy = new Map(channelCounts.map((r) => [r.serviceId, r.total]));
  return rows.map((row) => ({
    ...row,
    collectionCount: collectionsBy.get(row.id) ?? 0,
    channelCount: channelsBy.get(row.id) ?? 0,
  }));
}

export async function loadServiceBySlug(slug: string): Promise<ServiceDetail | null> {
  const [row] = await db.select().from(service).where(eq(service.slug, slug));
  if (!row) return null;
  return hydrateDetail(row);
}

export async function loadServiceById(id: string): Promise<ServiceDetail | null> {
  const [row] = await db.select().from(service).where(eq(service.id, id));
  if (!row) return null;
  return hydrateDetail(row);
}

async function hydrateDetail(row: ServiceRow): Promise<ServiceDetail> {
  const [collections, channels] = await Promise.all([
    db
      .select({
        collectionId: serviceCollection.collectionId,
        slug: collection.slug,
        name: collection.name,
        role: serviceCollection.role,
        position: serviceCollection.position,
      })
      .from(serviceCollection)
      .innerJoin(collection, eq(collection.id, serviceCollection.collectionId))
      .where(eq(serviceCollection.serviceId, row.id))
      // Primary first ('supporting' > 'primary' lexically), then operator order.
      .orderBy(asc(serviceCollection.role), asc(serviceCollection.position)),
    db
      .select({
        id: serviceChannel.id,
        apiKeyId: serviceChannel.apiKeyId,
        label: serviceChannel.label,
        grantName: apiKey.name,
        revokedAt: apiKey.revokedAt,
        createdAt: serviceChannel.createdAt,
      })
      .from(serviceChannel)
      .innerJoin(apiKey, eq(apiKey.id, serviceChannel.apiKeyId))
      .where(eq(serviceChannel.serviceId, row.id))
      .orderBy(asc(serviceChannel.createdAt)),
  ]);
  return {
    ...row,
    collections,
    channels: channels.map(({ revokedAt, ...c }) => ({ ...c, grantRevoked: revokedAt !== null })),
  };
}

export async function createService(input: {
  slug: string;
  name: string;
  purpose: string;
  audience?: string;
  ownerUserId?: string | null;
}): Promise<ServiceRow> {
  const [row] = await db
    .insert(service)
    .values({
      slug: input.slug,
      name: input.name,
      purpose: input.purpose,
      audience: input.audience ?? null,
      ownerUserId: input.ownerUserId ?? null,
    })
    .returning();
  return row!;
}

export async function updateService(
  id: string,
  patch: Partial<Pick<ServiceRow, "name" | "purpose" | "audience" | "ownerUserId" | "archivedAt">>,
): Promise<ServiceRow | null> {
  const [row] = await db
    .update(service)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(service.id, id))
    .returning();
  return row ?? null;
}

/** Idempotent hard delete. Link rows cascade; grants/collections are untouched. */
export async function deleteService(id: string): Promise<boolean> {
  const rows = await db.delete(service).where(eq(service.id, id)).returning({ id: service.id });
  return rows.length > 0;
}

/**
 * Attach (or re-role) a collection. `primary` demotes the current primary in
 * the same transaction so the partial unique index can never trip mid-flight.
 */
export async function attachServiceCollection(
  serviceId: string,
  collectionId: string,
  role: ServiceCollectionRole,
): Promise<void> {
  await db.transaction(async (tx) => {
    if (role === "primary") {
      await tx
        .update(serviceCollection)
        .set({ role: "supporting" })
        .where(
          and(eq(serviceCollection.serviceId, serviceId), eq(serviceCollection.role, "primary")),
        );
    }
    const [row] = await tx
      .select({ max: count() })
      .from(serviceCollection)
      .where(eq(serviceCollection.serviceId, serviceId));
    await tx
      .insert(serviceCollection)
      .values({ serviceId, collectionId, role, position: row?.max ?? 0 })
      .onConflictDoUpdate({
        target: [serviceCollection.serviceId, serviceCollection.collectionId],
        set: { role },
      });
  });
}

export async function detachServiceCollection(
  serviceId: string,
  collectionId: string,
): Promise<boolean> {
  const rows = await db
    .delete(serviceCollection)
    .where(
      and(
        eq(serviceCollection.serviceId, serviceId),
        eq(serviceCollection.collectionId, collectionId),
      ),
    )
    .returning({ collectionId: serviceCollection.collectionId });
  return rows.length > 0;
}

export async function listServiceCollectionIds(serviceId: string): Promise<string[]> {
  const rows = await db
    .select({ collectionId: serviceCollection.collectionId })
    .from(serviceCollection)
    .where(eq(serviceCollection.serviceId, serviceId));
  return rows.map((r) => r.collectionId);
}

export async function attachServiceChannel(
  serviceId: string,
  apiKeyId: string,
  label: string,
): Promise<{ id: string }> {
  const [row] = await db
    .insert(serviceChannel)
    .values({ serviceId, apiKeyId, label })
    .returning({ id: serviceChannel.id });
  return row!;
}

export async function detachServiceChannel(serviceId: string, apiKeyId: string): Promise<boolean> {
  const rows = await db
    .delete(serviceChannel)
    .where(and(eq(serviceChannel.serviceId, serviceId), eq(serviceChannel.apiKeyId, apiKeyId)))
    .returning({ id: serviceChannel.id });
  return rows.length > 0;
}

/** Every grant currently attached as a channel (any service). */
export async function listAllChannelGrantIds(): Promise<string[]> {
  const rows = await db.select({ apiKeyId: serviceChannel.apiKeyId }).from(serviceChannel);
  return rows.map((r) => r.apiKeyId);
}

/** The service a grant already serves as a channel, if any (global 1:1). */
export async function findServiceForGrant(
  apiKeyId: string,
): Promise<{ serviceId: string; slug: string; name: string } | null> {
  const [row] = await db
    .select({ serviceId: serviceChannel.serviceId, slug: service.slug, name: service.name })
    .from(serviceChannel)
    .innerJoin(service, eq(service.id, serviceChannel.serviceId))
    .where(eq(serviceChannel.apiKeyId, apiKeyId));
  return row ?? null;
}
