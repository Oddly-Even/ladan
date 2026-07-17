/**
 * Service-ownership guards — the enforcement side of the service aggregate.
 * A grant that serves as a service channel, a collection a service declares,
 * and a completion endpoint whose grant is a channel are all "owned": their
 * policy and lifecycle belong to the service, and the generic mutation
 * commands reject them so the service can never be changed behind its back.
 * The service commands mutate through non-public cores instead — there is no
 * bypass flag.
 */
import { inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { apiKey } from "@/lib/db/schema";
import { listBindingsForConnection } from "@/lib/grants/target-bindings";
import { findServiceForGrant } from "./store";
import { mapServicesByCollectionIds, mapServicesByGrantIds, type ServiceRef } from "./relations";
import { ServiceCommandError } from "./errors";

/**
 * Reject the generic mutation when the grant is a service channel. The error
 * names the owning service so both operators (translated) and MCP callers
 * (verbatim English) know where to go instead.
 */
export async function assertGrantNotServiceOwned(apiKeyId: string): Promise<void> {
  const owner = await findServiceForGrant(apiKeyId);
  if (!owner) return;
  throw new ServiceCommandError(
    "GRANT_SERVICE_OWNED",
    { service: owner.name, slug: owner.slug },
    `this grant is a channel of service "${owner.name}" — manage it from the service (slug: ${owner.slug})`,
  );
}

/** The services a collection is declared knowledge of (archived included). */
export async function listServicesForCollection(collectionId: string): Promise<ServiceRef[]> {
  const map = await mapServicesByCollectionIds([collectionId]);
  return map.get(collectionId) ?? [];
}

/**
 * Reject collection deletion while any service declares it as knowledge —
 * detach it from those services first (or archive/delete the services).
 */
export async function assertCollectionNotServiceAttached(collectionId: string): Promise<void> {
  const services = await listServicesForCollection(collectionId);
  if (services.length === 0) return;
  const names = services.map((s) => s.name).join(", ");
  throw new ServiceCommandError(
    "COLLECTION_SERVICE_ATTACHED",
    { services: names, count: services.length },
    `this collection is knowledge of ${services.length} service(s): ${names} — detach it from the service(s) before deleting`,
  );
}

/**
 * Distinct services declaring any of these collections — the impact set a
 * disruptive source/collection change must warn about.
 */
export async function listServicesForCollections(
  collectionIds: readonly string[],
): Promise<ServiceRef[]> {
  const map = await mapServicesByCollectionIds(collectionIds);
  const seen = new Map<string, ServiceRef>();
  for (const refs of map.values()) {
    for (const ref of refs) if (!seen.has(ref.id)) seen.set(ref.id, ref);
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, "sv"));
}

/**
 * Reject connection deletion while any grant binding remains on it. The error
 * lists the services whose channels are provisioned there AND the standalone
 * grants, so the operator knows exactly what to unpublish/unprovision first.
 * Deleting the connection row would strand every installed bearer.
 */
export async function assertConnectionHasNoBindings(connectionId: string): Promise<void> {
  const bindings = await listBindingsForConnection(connectionId);
  if (bindings.length === 0) return;
  const grantIds = bindings.map((b) => b.apiKeyId);
  const [serviceMap, grantRows] = await Promise.all([
    mapServicesByGrantIds(grantIds),
    db
      .select({ id: apiKey.id, name: apiKey.name })
      .from(apiKey)
      .where(inArray(apiKey.id, grantIds)),
  ]);
  const nameById = new Map(grantRows.map((row) => [row.id, row.name]));
  const services = new Map<string, string>();
  const standalone: string[] = [];
  for (const grantId of grantIds) {
    const owner = serviceMap.get(grantId);
    if (owner) services.set(owner.id, owner.name);
    else standalone.push(nameById.get(grantId) ?? grantId);
  }
  const serviceNames = [...services.values()].sort((a, b) => a.localeCompare(b, "sv"));
  const parts = [
    serviceNames.length > 0 ? `service(s): ${serviceNames.join(", ")}` : null,
    standalone.length > 0 ? `standalone grant(s): ${standalone.join(", ")}` : null,
  ].filter((part): part is string => part !== null);
  throw new ServiceCommandError(
    "CONNECTION_HAS_BINDINGS",
    {
      services: serviceNames.join(", "),
      grants: standalone.join(", "),
      count: bindings.length,
    },
    `this connection still has ${bindings.length} provisioned grant binding(s) — ${parts.join("; ")}. Unpublish the service channel(s) and unprovision the standalone grant(s) first`,
  );
}
