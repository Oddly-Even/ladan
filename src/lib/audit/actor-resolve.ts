/**
 * Resolve audit actor references to human-readable names.
 *
 * The audit log and every operator-created resource carry an actor as an
 * opaque `(actorKind, actorRef)` pair — `actorRef` is a `user.id` for
 * operators, an `api_key.id` for grants, and null/contextual for the machine
 * kinds (worker / system / anonymous / mcp-user). This is the single seam that
 * turns those refs into a `{ name, href }` for display, so the Logs viewer and
 * the per-resource "created by" indicator never drift.
 *
 * Batch by design: callers collect the distinct refs for a whole page and
 * resolve them in two queries (users + grants), not one per row.
 */
import { inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { apiKey } from "@/lib/db/schema";
import { loadUsersByIds } from "@/lib/auth/users";
import { auditActorHref } from "@/lib/audit/resource-links";

export type ActorRef = { kind: string; ref: string | null };

export type ResolvedActor = {
  kind: string;
  ref: string | null;
  /** Display name (`user.displayName` / `api_key.name`); null when unresolvable. */
  name: string | null;
  /** In-app link to the actor's own page, or null when it has none. */
  href: string | null;
};

/** Map key for a resolved actor — stable across both the build and the lookup. */
export function actorKey(kind: string, ref: string | null): string {
  return `${kind}:${ref ?? ""}`;
}

/**
 * Resolve a batch of actor refs to names, keyed by `actorKey(kind, ref)`.
 * Operator and api-key refs are looked up against `user` / `api_key`; every
 * other kind (or a deleted user/key) resolves to `name: null` so the caller can
 * fall back to the kind label + short ref. Refs with no `ref` are skipped.
 */
export async function resolveActors(refs: ActorRef[]): Promise<Map<string, ResolvedActor>> {
  const operatorIds = new Set<string>();
  const apiKeyIds = new Set<string>();
  for (const { kind, ref } of refs) {
    if (!ref) continue;
    if (kind === "operator") operatorIds.add(ref);
    else if (kind === "api-key") apiKeyIds.add(ref);
  }

  const [users, apiKeyRows] = await Promise.all([
    loadUsersByIds([...operatorIds]),
    apiKeyIds.size > 0
      ? db
          .select({ id: apiKey.id, name: apiKey.name })
          .from(apiKey)
          .where(inArray(apiKey.id, [...apiKeyIds]))
      : Promise.resolve([] as { id: string; name: string }[]),
  ]);
  const apiKeyNames = new Map(apiKeyRows.map((r) => [r.id, r.name]));

  const out = new Map<string, ResolvedActor>();
  for (const { kind, ref } of refs) {
    const key = actorKey(kind, ref);
    if (out.has(key)) continue;
    let name: string | null = null;
    if (ref) {
      if (kind === "operator") name = users.get(ref)?.displayName ?? null;
      else if (kind === "api-key") name = apiKeyNames.get(ref) ?? null;
    }
    out.set(key, { kind, ref, name, href: auditActorHref(kind, ref) });
  }
  return out;
}
