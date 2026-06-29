/**
 * Derive "who created this resource" from the audit log.
 *
 * No resource table stores a creator; instead every `admin.<resource>.create`
 * event already records `(actorKind, actorRef, targetType, targetId)`, and
 * every create command stamps the resource's UUID `id` as `targetId`. So the
 * creator is the actor of the *earliest* create event for that resource — and
 * because it is read-derived, it works retroactively for resources made before
 * this feature existed.
 *
 * Backed by the `audit_log_target_idx` index on `(target_type, target_id, seq)`.
 */
import { and, asc, eq, ilike, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { resolveActors, type ResolvedActor } from "@/lib/audit/actor-resolve";

/**
 * Resolve the creator of each resource of `targetType` whose id is in `ids`,
 * keyed by resource id. Resources with no recorded create event (or whose
 * creator no longer resolves to a name) are simply absent from the map.
 */
export async function loadCreators(
  targetType: string,
  ids: string[],
): Promise<Map<string, ResolvedActor>> {
  const out = new Map<string, ResolvedActor>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return out;

  // DISTINCT ON (target_id) ordered by seq asc → the first create wins.
  const rows = await db
    .selectDistinctOn([auditLog.targetId], {
      targetId: auditLog.targetId,
      actorKind: auditLog.actorKind,
      actorRef: auditLog.actorRef,
    })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.targetType, targetType),
        inArray(auditLog.targetId, unique),
        ilike(auditLog.action, "%.create"),
      ),
    )
    .orderBy(auditLog.targetId, asc(auditLog.seq));

  const resolved = await resolveActors(rows.map((r) => ({ kind: r.actorKind, ref: r.actorRef })));
  for (const r of rows) {
    if (!r.targetId) continue;
    const actor = resolved.get(`${r.actorKind}:${r.actorRef ?? ""}`);
    if (actor) out.set(r.targetId, actor);
  }
  return out;
}
