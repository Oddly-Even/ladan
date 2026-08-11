/**
 * Service ("tjänst") persistence — plain queries and row mutations for the
 * `service` / `service_collection` / `service_channel` tables. Validation,
 * RBAC, and audit live in the command layer (`src/lib/commands/services.ts`);
 * this module only touches rows. Channel/collection link rows cascade with the
 * service — deleting a service NEVER deletes grants, collections, or anything
 * downstream.
 */
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { mintChannelRef } from "@/lib/runtime/channel-ref";
import { apiKey, collection, service, serviceChannel, serviceCollection } from "@/lib/db/schema";
import type { ProvisionGrantTarget } from "@/lib/schemas/provisioning";
import type {
  ServiceChannelCredentialMode,
  ServiceChannelMode,
  ServicePublicationPresentation,
  ServiceSetupState,
} from "@/lib/schemas/service";

export type ServiceRow = typeof service.$inferSelect;
export type ServiceListEntry = ServiceRow & {
  collectionCount: number;
  channelCount: number;
};

export type ServiceDetail = ServiceRow & {
  collections: {
    collectionId: string;
    slug: string;
    name: string;
    /** Authoring default only; all attached spaces contribute equally to retrieval. */
    contentDefault: boolean;
  }[];
  channels: {
    id: string;
    apiKeyId: string;
    label: string;
    mode: ServiceChannelMode;
    /** Public token in this channel's runtime endpoint URL. */
    channelRef: string;
    credentialMode: ServiceChannelCredentialMode;
    grantName: string;
    grantRevoked: boolean;
    publicationTarget: ProvisionGrantTarget | null;
    publicationPresentation: ServicePublicationPresentation | null;
    lastOperation: "publish" | "sync" | "unpublish" | null;
    lastOperationAttemptAt: Date | null;
    lastOperationError: string | null;
    accessAcknowledgedAt: Date | null;
    accessAcknowledgedBy: string | null;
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

/**
 * Every service, fully hydrated, in a constant number of queries — the registry
 * read model. `hydrateDetail` per row would issue 2N queries; here the two link
 * tables are fetched once and bucketed in memory. Ordering and the
 * `contentDefault` derivation are shared with the single-service path via
 * `assembleDetail`, so a service reads identically whichever loader produced it.
 */
export async function listServiceDetails(opts?: {
  includeArchived?: boolean;
}): Promise<ServiceDetail[]> {
  const rows = await db
    .select()
    .from(service)
    .where(opts?.includeArchived ? undefined : isNull(service.archivedAt))
    .orderBy(asc(service.name));
  if (rows.length === 0) return [];
  const serviceIds = rows.map((row) => row.id);

  const [collections, channels] = await Promise.all([
    db
      .select({
        serviceId: serviceCollection.serviceId,
        collectionId: serviceCollection.collectionId,
        slug: collection.slug,
        name: collection.name,
        isContentDefault: serviceCollection.isContentDefault,
        attachedAt: serviceCollection.attachedAt,
      })
      .from(serviceCollection)
      .innerJoin(collection, eq(collection.id, serviceCollection.collectionId))
      .where(inArray(serviceCollection.serviceId, serviceIds))
      // The single-service ordering keys, minus the per-service name tiebreak
      // (which needs the row) — that one is re-applied per bucket below.
      .orderBy(
        desc(serviceCollection.isContentDefault),
        asc(serviceCollection.attachedAt),
        asc(collection.name),
      ),
    db
      .select({
        serviceId: serviceChannel.serviceId,
        id: serviceChannel.id,
        apiKeyId: serviceChannel.apiKeyId,
        label: serviceChannel.label,
        mode: serviceChannel.mode,
        channelRef: serviceChannel.channelRef,
        credentialMode: serviceChannel.credentialMode,
        grantName: apiKey.name,
        revokedAt: apiKey.revokedAt,
        publicationTarget: serviceChannel.publicationTarget,
        publicationPresentation: serviceChannel.publicationPresentation,
        lastOperation: serviceChannel.lastOperation,
        lastOperationAttemptAt: serviceChannel.lastOperationAttemptAt,
        lastOperationError: serviceChannel.lastOperationError,
        accessAcknowledgedAt: serviceChannel.accessAcknowledgedAt,
        accessAcknowledgedBy: serviceChannel.accessAcknowledgedBy,
        createdAt: serviceChannel.createdAt,
      })
      .from(serviceChannel)
      .innerJoin(apiKey, eq(apiKey.id, serviceChannel.apiKeyId))
      .where(inArray(serviceChannel.serviceId, serviceIds))
      .orderBy(asc(serviceChannel.createdAt)),
  ]);

  const collectionsBy = new Map<string, typeof collections>();
  for (const entry of collections) {
    const bucket = collectionsBy.get(entry.serviceId);
    if (bucket) bucket.push(entry);
    else collectionsBy.set(entry.serviceId, [entry]);
  }
  const channelsBy = new Map<string, typeof channels>();
  for (const entry of channels) {
    const bucket = channelsBy.get(entry.serviceId);
    if (bucket) bucket.push(entry);
    else channelsBy.set(entry.serviceId, [entry]);
  }

  return rows.map((row) => {
    // Re-apply the `collection.name = service.name` tiebreak the SQL can't do
    // across services: a space named after its service sorts first among peers
    // sharing an isContentDefault/attachedAt rank.
    const bucket = [...(collectionsBy.get(row.id) ?? [])].sort((a, b) => {
      if (a.isContentDefault !== b.isContentDefault) return a.isContentDefault ? -1 : 1;
      const aNamed = a.name === row.name;
      const bNamed = b.name === row.name;
      if (aNamed !== bNamed) return aNamed ? -1 : 1;
      const byAttached = a.attachedAt.getTime() - b.attachedAt.getTime();
      return byAttached !== 0 ? byAttached : a.name.localeCompare(b.name);
    });
    return assembleDetail(row, bucket, channelsBy.get(row.id) ?? []);
  });
}

/** How many services are archived — the registry's "visa arkiverade" affordance. */
export async function countArchivedServices(): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(service)
    .where(isNotNull(service.archivedAt));
  return row?.total ?? 0;
}

type DetailCollectionRow = {
  collectionId: string;
  slug: string;
  name: string;
  isContentDefault: boolean;
  attachedAt: Date;
};
type DetailChannelRow = ServiceDetail["channels"][number] & { revokedAt: Date | null };

/** The shared shaping step for both the single-service and batched loaders. */
function assembleDetail(
  row: ServiceRow,
  collections: DetailCollectionRow[],
  channels: (Omit<DetailChannelRow, "grantRevoked"> & { revokedAt: Date | null })[],
): ServiceDetail {
  const hasContentDefault = collections.some((entry) => entry.isContentDefault);
  return {
    ...row,
    collections: collections.map(
      ({ isContentDefault, attachedAt: _attachedAt, ...entry }, index) => ({
        ...entry,
        contentDefault: isContentDefault || (!hasContentDefault && index === 0),
      }),
    ),
    channels: channels.map(({ revokedAt, ...c }) => ({ ...c, grantRevoked: revokedAt !== null })),
  };
}

async function hydrateDetail(row: ServiceRow): Promise<ServiceDetail> {
  const [collections, channels] = await Promise.all([
    db
      .select({
        collectionId: serviceCollection.collectionId,
        slug: collection.slug,
        name: collection.name,
        isContentDefault: serviceCollection.isContentDefault,
        attachedAt: serviceCollection.attachedAt,
      })
      .from(serviceCollection)
      .innerJoin(collection, eq(collection.id, serviceCollection.collectionId))
      .where(eq(serviceCollection.serviceId, row.id))
      .orderBy(
        desc(serviceCollection.isContentDefault),
        desc(sql`${collection.name} = ${row.name}`),
        asc(serviceCollection.attachedAt),
        asc(collection.name),
      ),
    db
      .select({
        id: serviceChannel.id,
        apiKeyId: serviceChannel.apiKeyId,
        label: serviceChannel.label,
        mode: serviceChannel.mode,
        channelRef: serviceChannel.channelRef,
        credentialMode: serviceChannel.credentialMode,
        grantName: apiKey.name,
        revokedAt: apiKey.revokedAt,
        publicationTarget: serviceChannel.publicationTarget,
        publicationPresentation: serviceChannel.publicationPresentation,
        lastOperation: serviceChannel.lastOperation,
        lastOperationAttemptAt: serviceChannel.lastOperationAttemptAt,
        lastOperationError: serviceChannel.lastOperationError,
        accessAcknowledgedAt: serviceChannel.accessAcknowledgedAt,
        accessAcknowledgedBy: serviceChannel.accessAcknowledgedBy,
        createdAt: serviceChannel.createdAt,
      })
      .from(serviceChannel)
      .innerJoin(apiKey, eq(apiKey.id, serviceChannel.apiKeyId))
      .where(eq(serviceChannel.serviceId, row.id))
      .orderBy(asc(serviceChannel.createdAt)),
  ]);
  return assembleDetail(row, collections, channels);
}

export async function createService(input: {
  slug: string;
  name: string;
  purpose?: string;
  audience?: string;
  capabilities?: ServiceRow["capabilityScope"];
  knowledgeTags?: string[] | null;
  ownerUserId?: string | null;
  origin?: ServiceRow["origin"];
}): Promise<ServiceRow> {
  const [row] = await db
    .insert(service)
    .values({
      slug: input.slug,
      name: input.name,
      purpose: input.purpose ?? null,
      audience: input.audience ?? null,
      capabilityScope: input.capabilities,
      knowledgeTags: input.knowledgeTags?.length ? input.knowledgeTags : null,
      ownerUserId: input.ownerUserId ?? null,
      origin: input.origin ?? "created",
    })
    .returning();
  return row!;
}

export async function updateService(
  id: string,
  patch: Partial<
    Pick<
      ServiceRow,
      | "name"
      | "purpose"
      | "audience"
      | "ownerUserId"
      | "archivedAt"
      | "migrationReviewedAt"
      | "migrationReviewedBy"
      | "setupState"
      | "knowledgeTags"
    > & {
      capabilities: ServiceRow["capabilityScope"];
    }
  >,
): Promise<ServiceRow | null> {
  const { capabilities, ...rowPatch } = patch;
  const [row] = await db
    .update(service)
    .set({
      ...rowPatch,
      ...(capabilities !== undefined ? { capabilityScope: capabilities } : {}),
      updatedAt: new Date(),
    })
    .where(eq(service.id, id))
    .returning();
  return row ?? null;
}

/** Idempotent hard delete. Link rows cascade; grants/collections are untouched. */
export async function deleteService(id: string): Promise<boolean> {
  const rows = await db.delete(service).where(eq(service.id, id)).returning({ id: service.id });
  return rows.length > 0;
}

export async function attachServiceCollection(
  serviceId: string,
  collectionId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const existing = await tx
      .select({
        collectionId: serviceCollection.collectionId,
        isContentDefault: serviceCollection.isContentDefault,
      })
      .from(serviceCollection)
      .innerJoin(collection, eq(collection.id, serviceCollection.collectionId))
      .innerJoin(service, eq(service.id, serviceCollection.serviceId))
      .where(eq(serviceCollection.serviceId, serviceId))
      .orderBy(
        desc(sql`${collection.name} = ${service.name}`),
        asc(serviceCollection.attachedAt),
        asc(collection.name),
      );

    // Lazily normalize pre-migration services before adding another space so
    // the new attachment never unexpectedly steals their visible default.
    if (existing.length > 0 && !existing.some((entry) => entry.isContentDefault)) {
      await tx
        .update(serviceCollection)
        .set({ isContentDefault: true })
        .where(
          and(
            eq(serviceCollection.serviceId, serviceId),
            eq(serviceCollection.collectionId, existing[0]!.collectionId),
          ),
        );
    }

    await tx
      .insert(serviceCollection)
      .values({
        serviceId,
        collectionId,
        isContentDefault: existing.length === 0,
      })
      .onConflictDoNothing();
  });
}

export async function detachServiceCollection(
  serviceId: string,
  collectionId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .delete(serviceCollection)
      .where(
        and(
          eq(serviceCollection.serviceId, serviceId),
          eq(serviceCollection.collectionId, collectionId),
        ),
      )
      .returning({ collectionId: serviceCollection.collectionId });
    if (rows.length === 0) return false;

    const [currentDefault] = await tx
      .select({ collectionId: serviceCollection.collectionId })
      .from(serviceCollection)
      .where(
        and(
          eq(serviceCollection.serviceId, serviceId),
          eq(serviceCollection.isContentDefault, true),
        ),
      )
      .limit(1);
    if (!currentDefault) {
      const [next] = await tx
        .select({ collectionId: serviceCollection.collectionId })
        .from(serviceCollection)
        .innerJoin(collection, eq(collection.id, serviceCollection.collectionId))
        .innerJoin(service, eq(service.id, serviceCollection.serviceId))
        .where(eq(serviceCollection.serviceId, serviceId))
        .orderBy(
          desc(sql`${collection.name} = ${service.name}`),
          asc(serviceCollection.attachedAt),
          asc(collection.name),
        )
        .limit(1);
      if (next) {
        await tx
          .update(serviceCollection)
          .set({ isContentDefault: true })
          .where(
            and(
              eq(serviceCollection.serviceId, serviceId),
              eq(serviceCollection.collectionId, next.collectionId),
            ),
          );
      }
    }
    return true;
  });
}

export async function setServiceContentDefault(
  serviceId: string,
  collectionId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [attached] = await tx
      .select({ collectionId: serviceCollection.collectionId })
      .from(serviceCollection)
      .where(
        and(
          eq(serviceCollection.serviceId, serviceId),
          eq(serviceCollection.collectionId, collectionId),
        ),
      )
      .limit(1);
    if (!attached) return false;

    await tx
      .update(serviceCollection)
      .set({ isContentDefault: false })
      .where(
        and(
          eq(serviceCollection.serviceId, serviceId),
          eq(serviceCollection.isContentDefault, true),
        ),
      );
    await tx
      .update(serviceCollection)
      .set({ isContentDefault: true })
      .where(
        and(
          eq(serviceCollection.serviceId, serviceId),
          eq(serviceCollection.collectionId, collectionId),
        ),
      );
    return true;
  });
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
  mode: ServiceChannelMode,
  publication?: {
    /** How callers authenticate at the runtime URL. Defaults to `api_key`. */
    credentialMode?: ServiceChannelCredentialMode;
    publicationTarget?: ProvisionGrantTarget | null;
    publicationPresentation?: ServicePublicationPresentation | null;
    accessAcknowledgedAt?: Date | null;
    accessAcknowledgedBy?: string | null;
  },
): Promise<{ id: string; channelRef: string }> {
  const [row] = await db
    .insert(serviceChannel)
    // Every channel gets its runtime URL token at birth — the derived endpoint
    // `/mcp/runtime/{channelRef}` exists as soon as the row does, with no
    // separate provisioning step to fail.
    .values({ serviceId, apiKeyId, label, mode, channelRef: mintChannelRef(), ...publication })
    .returning({ id: serviceChannel.id, channelRef: serviceChannel.channelRef });
  return row!;
}

/**
 * Update a channel's publication bookkeeping (intent, attempt/error stamps,
 * acknowledgment). Undefined fields are left untouched; explicit nulls clear.
 */
export async function updateServiceChannel(
  serviceId: string,
  apiKeyId: string,
  patch: Partial<{
    apiKeyId: string;
    label: string;
    mode: ServiceChannelMode;
    credentialMode: ServiceChannelCredentialMode;
    publicationTarget: ProvisionGrantTarget | null;
    publicationPresentation: ServicePublicationPresentation | null;
    lastOperation: "publish" | "sync" | "unpublish" | null;
    lastOperationAttemptAt: Date | null;
    lastOperationError: string | null;
    accessAcknowledgedAt: Date | null;
    accessAcknowledgedBy: string | null;
  }>,
): Promise<boolean> {
  const rows = await db
    .update(serviceChannel)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(serviceChannel.serviceId, serviceId), eq(serviceChannel.apiKeyId, apiKeyId)))
    .returning({ id: serviceChannel.id });
  return rows.length > 0;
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

/**
 * Cheap per-request signal for the sidebar's Tjänster attention dot: services
 * awaiting migration review plus channels with a recorded publish failure.
 * Deliberately NOT the full lifecycle fold (which needs delivery/drift/source
 * resolution per service) — the strong "an operator must act" signals only.
 */
export async function countServicesNeedingAttention(): Promise<number> {
  const [unreviewed, failed] = await Promise.all([
    db
      .select({ total: count() })
      .from(service)
      .where(
        and(
          eq(service.origin, "migrated"),
          isNull(service.migrationReviewedAt),
          isNull(service.archivedAt),
        ),
      ),
    db
      .select({ total: count() })
      .from(serviceChannel)
      .where(isNotNull(serviceChannel.lastOperationError)),
  ]);
  return (unreviewed[0]?.total ?? 0) + (failed[0]?.total ?? 0);
}

export async function saveServiceSetupState(
  serviceId: string,
  setupState: ServiceSetupState | null,
): Promise<ServiceRow | null> {
  return updateService(serviceId, { setupState });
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
