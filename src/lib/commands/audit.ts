/**
 * Spread the actor attribution from an `AuthzContext` into the audit attrs a
 * command passes to `withAudit`. Keeps every command's audit call identical
 * regardless of whether the caller is an operator (UI/playground) or an
 * api-key (wire) — the only difference is these three fields.
 */
import type { AuthzContext } from "@/lib/auth/authz-context";

export function actorFields(authz: AuthzContext): {
  actorKind: AuthzContext["actorKind"];
  actorRef: string | null;
  sessionRef: string | null;
} {
  return { actorKind: authz.actorKind, actorRef: authz.actorRef, sessionRef: authz.sessionRef };
}
