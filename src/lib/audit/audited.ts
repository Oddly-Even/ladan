/**
 * `withAudit(...)` wraps an action body so success and failure both
 * land in the audit log automatically. The wrapped function still
 * throws on failure — the wrapper only adds bookkeeping.
 *
 * Designed for the operator-UI server actions and for any other call
 * site whose audit semantics fit the "wrap a function call and record
 * its outcome" shape.
 */
import { recordAudit } from "./recorder";
import type { ActorKind, AuditAction } from "./types";

export type WithAuditAttrs = {
  action: AuditAction;
  actorKind?: ActorKind;
  actorRef?: string | null;
  sessionRef?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  toolName?: string | null;
  params?: unknown;
};

export async function withAudit<T>(attrs: WithAuditAttrs, fn: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  try {
    const result = await fn();
    await recordAudit({
      action: attrs.action,
      actorKind: attrs.actorKind ?? "operator",
      actorRef: attrs.actorRef ?? null,
      sessionRef: attrs.sessionRef ?? null,
      targetType: attrs.targetType ?? null,
      targetId: attrs.targetId ?? null,
      toolName: attrs.toolName ?? null,
      params: attrs.params,
      result: "ok",
      latencyMs: Date.now() - startedAt,
    });
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordAudit({
      action: attrs.action,
      actorKind: attrs.actorKind ?? "operator",
      actorRef: attrs.actorRef ?? null,
      sessionRef: attrs.sessionRef ?? null,
      targetType: attrs.targetType ?? null,
      targetId: attrs.targetId ?? null,
      toolName: attrs.toolName ?? null,
      params: attrs.params,
      result: "error",
      errorMessage: message.slice(0, 1000),
      latencyMs: Date.now() - startedAt,
    });
    throw err;
  }
}
