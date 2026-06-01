/**
 * `withAudit(...)` wraps an action body so success and failure both land
 * in the audit log automatically. The wrapped function still throws on
 * failure — the wrapper only adds bookkeeping.
 *
 * For operator-UI calls (server actions, REST routes behind the session
 * gate) the wrapper auto-fills `actorRef = session.userId` and
 * `params.sessionIssuer = session.issuer`, so individual callers don't
 * have to plumb the current user through every invocation. Callers that
 * already know the actor (e.g. background workers) can pass `actorKind`
 * + `actorRef` explicitly and the wrapper skips the session lookup.
 */
import { getSession } from "@/lib/auth/session";
import { recordAudit } from "./recorder";
import type { ActorKind, AuditAction } from "./types";

export type WithAuditAttrs<T = unknown> = {
  action: AuditAction;
  actorKind?: ActorKind;
  actorRef?: string | null;
  sessionRef?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  /**
   * Derive the canonical target id (the resource UUID) from the successful
   * result. Prefer this over a static `targetId` whenever the id is only known
   * after the operation runs (creates) or the caller only holds a slug
   * (updates/deletes) — storing a slug in `targetId` poisons the column for any
   * consumer that joins it against a `uuid` primary key. On the error path there
   * is no result, so the static `targetId` is recorded instead.
   */
  resolveTargetId?: (result: T) => string | null;
  toolName?: string | null;
  params?: unknown;
};

async function resolveActor(
  attrs: Pick<WithAuditAttrs, "actorKind" | "actorRef">,
): Promise<{ kind: ActorKind; ref: string | null; extra: Record<string, unknown> }> {
  if (attrs.actorKind && attrs.actorKind !== "operator") {
    return { kind: attrs.actorKind, ref: attrs.actorRef ?? null, extra: {} };
  }
  // Operator path — auto-fill from the cookie session when present. Outside
  // a request context (e.g. CLI seeding) `getSession` returns null and we
  // fall back to whatever the caller passed.
  try {
    const session = await getSession();
    if (session) {
      return {
        kind: "operator",
        ref: session.userId,
        extra: { sessionIssuer: session.issuer },
      };
    }
  } catch {
    // getSession requires a request context; fall through.
  }
  return { kind: attrs.actorKind ?? "operator", ref: attrs.actorRef ?? null, extra: {} };
}

function mergeParams(params: unknown, extra: Record<string, unknown>): unknown {
  if (Object.keys(extra).length === 0) return params;
  if (params == null) return { ...extra };
  if (typeof params === "object" && !Array.isArray(params)) {
    return { ...(params as Record<string, unknown>), ...extra };
  }
  return { value: params, ...extra };
}

export async function withAudit<T>(attrs: WithAuditAttrs<T>, fn: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  const actor = await resolveActor(attrs);
  const mergedParams = mergeParams(attrs.params, actor.extra);
  try {
    const result = await fn();
    const targetId = attrs.resolveTargetId?.(result) ?? attrs.targetId ?? null;
    await recordAudit({
      action: attrs.action,
      actorKind: actor.kind,
      actorRef: actor.ref,
      sessionRef: attrs.sessionRef ?? null,
      targetType: attrs.targetType ?? null,
      targetId,
      toolName: attrs.toolName ?? null,
      params: mergedParams,
      result: "ok",
      latencyMs: Date.now() - startedAt,
    });
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordAudit({
      action: attrs.action,
      actorKind: actor.kind,
      actorRef: actor.ref,
      sessionRef: attrs.sessionRef ?? null,
      targetType: attrs.targetType ?? null,
      targetId: attrs.targetId ?? null,
      toolName: attrs.toolName ?? null,
      params: mergedParams,
      result: "error",
      errorMessage: message.slice(0, 1000),
      latencyMs: Date.now() - startedAt,
    });
    throw err;
  }
}
