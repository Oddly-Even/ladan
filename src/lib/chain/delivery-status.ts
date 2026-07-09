/**
 * The leverans axis of the chain — the one place that folds a grant's binding
 * (`grant_target_binding`), chat surface (`completion_endpoint`), and drift
 * fingerprint into the delivery vocabulary every chain surface shares:
 *
 *  - **waiting** (Väntar på verktyg) — the grant exists but nothing downstream
 *    serves it: no integration binding and no enabled chat endpoint.
 *  - **active** (Aktiv) — provisioned to an integration with a matching
 *    fingerprint, or served live by an enabled chat endpoint (chat has no
 *    drift concept: Ladan serves it, nothing is pushed downstream).
 *  - **outOfSync** (Ur synk) — provisioned, but the grant has been edited since
 *    the last push (fingerprint mismatch, incl. pre-fingerprint bindings).
 *
 * Resolution rules mirror the Flöde board (`/pipeline`): a binding wins, a
 * chat grant is matched on `completion_endpoint.grant_id`, `[]` collection
 * ceiling means unrestricted.
 */
import { inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { completionEndpoint } from "@/lib/db/schema";
import { listGrantsReachingCollection, type ApiKeyWithScope } from "@/lib/auth/api-keys";
import { findBindingsForGrants } from "@/lib/grants/target-bindings";
import { computeDriftForBindings } from "@/lib/grants/provision-fingerprint";

export type GrantDeliveryState = "waiting" | "active" | "outOfSync";

export type GrantDeliveryStatus = {
  apiKeyId: string;
  name: string;
  state: GrantDeliveryState;
  /** The tool serving the delivery; null ⇔ `waiting`. */
  tool:
    | { kind: "integration"; targetType: string; connectionId: string; targetRef: string }
    | { kind: "chat"; endpointId: string; slug: string; name: string }
    | null;
  /** Empty collection ceiling ⇒ the grant reaches ALL collections. */
  unrestricted: boolean;
};

export type DeliveryStatusCounts = {
  total: number;
  waiting: number;
  active: number;
  /** Null when drift was not computed (binding count above the check cap). */
  outOfSync: number | null;
};

/**
 * Instance-wide drift is recomputed per binding (a handful of indexed queries
 * each); above this many bindings the overview skips it (`outOfSync: null`)
 * rather than stall the dashboard. Per-collection checks always run — a
 * collection reaches a few grants at most.
 */
const DRIFT_CHECK_MAX = 50;

export type DeliveryStatusResolution = {
  statuses: GrantDeliveryStatus[];
  /** False when the binding count exceeded the drift cap — `outOfSync` is unknown. */
  driftChecked: boolean;
};

/** Fold grant delivery states for the given grants (bindings + chat + drift). */
export async function resolveDeliveryStatuses(
  grants: ApiKeyWithScope[],
  opts?: { checkDrift?: boolean },
): Promise<DeliveryStatusResolution> {
  const active = grants.filter((g) => g.revokedAt === null);
  if (active.length === 0) return { statuses: [], driftChecked: true };

  const ids = active.map((g) => g.id);
  const [bindings, chatRows] = await Promise.all([
    findBindingsForGrants(ids),
    db
      .select({
        id: completionEndpoint.id,
        slug: completionEndpoint.slug,
        name: completionEndpoint.name,
        enabled: completionEndpoint.enabled,
        grantId: completionEndpoint.grantId,
      })
      .from(completionEndpoint)
      .where(inArray(completionEndpoint.grantId, ids)),
  ]);
  const bindingByGrant = new Map(bindings.map((b) => [b.apiKeyId, b]));
  const chatByGrant = new Map(chatRows.map((r) => [r.grantId, r]));

  const checkDrift = opts?.checkDrift ?? bindings.length <= DRIFT_CHECK_MAX;
  const drift = checkDrift ? await computeDriftForBindings(bindings) : new Map<string, boolean>();

  const statuses = active.map((grant): GrantDeliveryStatus => {
    const binding = bindingByGrant.get(grant.id);
    const chat = chatByGrant.get(grant.id);
    if (binding) {
      return {
        apiKeyId: grant.id,
        name: grant.name,
        state: checkDrift && drift.get(grant.id) ? "outOfSync" : "active",
        tool: {
          kind: "integration",
          targetType: binding.targetType,
          connectionId: binding.connectionId,
          targetRef: binding.targetRef,
        },
        unrestricted: grant.collectionIds.length === 0,
      };
    }
    if (chat?.enabled) {
      return {
        apiKeyId: grant.id,
        name: grant.name,
        state: "active",
        tool: { kind: "chat", endpointId: chat.id, slug: chat.slug, name: chat.name },
        unrestricted: grant.collectionIds.length === 0,
      };
    }
    // A chat grant whose endpoint is disabled also waits — nothing serves it.
    return {
      apiKeyId: grant.id,
      name: grant.name,
      state: "waiting",
      tool: null,
      unrestricted: grant.collectionIds.length === 0,
    };
  });
  return { statuses, driftChecked: checkDrift };
}

export function foldDeliveryCounts(resolution: DeliveryStatusResolution): DeliveryStatusCounts {
  const { statuses, driftChecked } = resolution;
  return {
    total: statuses.length,
    waiting: statuses.filter((s) => s.state === "waiting").length,
    active: statuses.filter((s) => s.state === "active").length,
    outOfSync: driftChecked ? statuses.filter((s) => s.state === "outOfSync").length : null,
  };
}

/**
 * Whether ANY delivery is live — a provisioned binding on a non-revoked grant
 * or an enabled chat endpoint. Backs the sidebar's Leveranser warning dot
 * (shown until the first active delivery exists). One EXISTS query.
 */
export async function hasAnyActiveDelivery(): Promise<boolean> {
  const [row] = await db.execute<{ any: boolean }>(sql`
    SELECT EXISTS(
      SELECT 1 FROM grant_target_binding gtb
      JOIN api_key ak ON ak.id = gtb.api_key_id
      WHERE ak.revoked_at IS NULL
    ) OR EXISTS(
      SELECT 1 FROM completion_endpoint WHERE enabled
    ) AS any
  `);
  return row?.any ?? false;
}

export type CollectionDeliveryState = "notDelivered" | "waiting" | "active" | "outOfSync";

/**
 * One chip state for a collection, folded act-on-worst across the grants that
 * REACH it (explicit ceiling rows + unrestricted grants + chat grants):
 * no grant ⇒ notDelivered; none live ⇒ waiting; ≥1 drifted ⇒ outOfSync (the
 * operator must act, even when another delivery is in sync); else active.
 */
export async function resolveCollectionDeliveryState(collectionId: string): Promise<{
  state: CollectionDeliveryState;
  grants: GrantDeliveryStatus[];
}> {
  const reaching = await listGrantsReachingCollection(collectionId);
  const { statuses: grants } = await resolveDeliveryStatuses(reaching, { checkDrift: true });
  if (grants.length === 0) return { state: "notDelivered", grants };
  if (grants.some((g) => g.state === "outOfSync")) return { state: "outOfSync", grants };
  if (grants.some((g) => g.state === "active")) return { state: "active", grants };
  return { state: "waiting", grants };
}

/**
 * Collections no non-revoked grant reaches (neither an explicit ceiling row nor
 * an unrestricted grant) — the "N ytor väntar på leverans" list. When any
 * unrestricted active grant exists, every collection is reached and this is
 * empty by construction.
 */
export async function listUndeliveredCollections(): Promise<
  { id: string; name: string; slug: string }[]
> {
  const rows = await db.execute<{ id: string; name: string; slug: string }>(sql`
    SELECT c.id::text, c.name, c.slug
    FROM collection c
    WHERE NOT EXISTS(
        SELECT 1
        FROM api_key_collection akc
        JOIN api_key ak ON ak.id = akc.api_key_id
        WHERE akc.collection_id = c.id AND ak.revoked_at IS NULL
      )
      AND NOT EXISTS(
        SELECT 1
        FROM api_key ak
        WHERE ak.revoked_at IS NULL
          AND NOT EXISTS(SELECT 1 FROM api_key_collection akc WHERE akc.api_key_id = ak.id)
      )
    ORDER BY c.name
  `);
  return [...rows];
}
