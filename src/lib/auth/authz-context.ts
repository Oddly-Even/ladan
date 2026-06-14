/**
 * Transport-agnostic authorization context — the shared seam that lets the
 * web UI and the management MCP server run the *same* command functions.
 *
 * Server actions read the operator from the cookie session; MCP tools read the
 * caller from the bearer/OAuth handshake (or the in-process playground). Both
 * boil down to "who is acting + what may they do", which is exactly an
 * `AuthzContext`. Commands (`src/lib/commands/**`) take one of these instead of
 * reaching for the ambient session, so the two view layers can never drift on
 * authz or audit-actor attribution.
 *
 * This module is deliberately free of `next/navigation` (no redirects) and of
 * any MCP imports, so both the action layer and the MCP layer can depend on it
 * without dragging in the other's graph. The redirecting `authzFromSession`
 * lives in `authz.ts` next to the other session gates.
 */
import type { ActorKind } from "@/lib/audit/types";
import {
  abilityForRole,
  type Action,
  type AppAbility,
  type Subject,
  type UserRole,
} from "@/lib/auth/rbac";
// Type-only import — capabilities.ts is a pure-constants module, so this adds
// nothing to the runtime graph (the module stays MCP-import-free at runtime).
import type { Capability } from "@/lib/mcp/tools/capabilities";
// Type-only import — `domain-scope.ts` carries the runtime DB graph; importing
// just the type keeps this module free of it (the scope is resolved by the auth
// gates and threaded in; the check below is inlined to avoid a value import).
import type { DomainScope } from "@/lib/auth/domain-scope";

/**
 * The acting principal behind an MCP tool call. Populated by the `/mcp/{slug}`
 * route (wire) or the playground connection (in-process) onto `ToolContext`.
 * `oauth` is carried for audit/forward-compat but rejected by the management
 * authz path in v1 (no sub→user→role mapping yet). An api-key actor carries
 * its grant's capability ceiling so privileged builders can require an
 * explicit-only capability (`management`, `openwebui_admin`) — `null` means
 * the all-implicit scope, which never includes those.
 */
export type ToolCallerActor =
  | { kind: "operator"; userId: string; role: UserRole }
  | { kind: "api-key"; apiKeyId: string; capabilities: Capability[] | null }
  | { kind: "oauth"; sub: string };

/** Thrown when an `AuthzContext` denies an action. Adapters map it to their surface. */
export class AuthzError extends Error {
  readonly action: Action;
  readonly subject: Subject;
  constructor(action: Action, subject: Subject, message?: string) {
    super(message ?? `forbidden: cannot ${action} ${subject}`);
    this.name = "AuthzError";
    this.action = action;
    this.subject = subject;
  }
}

export type AuthzContext = {
  /** Audit actor kind — `operator` (UI/playground) or `api-key` (wire). */
  actorKind: Extract<ActorKind, "operator" | "api-key">;
  /** `user.id` for operators, `api_key.id` for keys. */
  actorRef: string | null;
  sessionRef: string | null;
  ability: AppAbility;
  /**
   * The operator's domain scope (operator-plane department blast-radius). The
   * unscoped default covers admins, the MCP api-key path, and every legacy
   * caller, so they behave exactly as before.
   */
  scope: DomainScope;
  /** Throw `AuthzError` unless the ability allows `action` on `subject`. */
  require(action: Action, subject: Subject): void;
  /**
   * Like `require`, but additionally asserts the operator's domain scope may
   * MUTATE every collection in `collectionIds` (unscoped contexts skip the
   * second check). Use for every command that writes a collection or one of its
   * sources — pass the owning collection id(s). Throws `AuthzError` on a
   * foreign-domain id.
   */
  requireOn(action: Action, subject: Subject, collectionIds: string[]): void;
};

export function makeAuthzContext(input: {
  actorKind: AuthzContext["actorKind"];
  actorRef: string | null;
  sessionRef?: string | null;
  ability: AppAbility;
  /** Defaults to unscoped (admins / MCP / legacy callers). */
  scope?: DomainScope;
}): AuthzContext {
  return {
    actorKind: input.actorKind,
    actorRef: input.actorRef,
    sessionRef: input.sessionRef ?? null,
    ability: input.ability,
    scope: input.scope ?? { unscoped: true },
    require(action, subject) {
      if (!this.ability.can(action, subject)) throw new AuthzError(action, subject);
    },
    requireOn(action, subject, collectionIds) {
      if (!this.ability.can(action, subject)) throw new AuthzError(action, subject);
      if (this.scope.unscoped) return;
      const writable = this.scope.writableIds;
      for (const id of collectionIds) {
        if (!writable.has(id)) {
          throw new AuthzError(
            action,
            subject,
            `forbidden: ${subject} ${id} is outside your domain scope`,
          );
        }
      }
    },
  };
}

/**
 * Build an `AuthzContext` for the MCP view from the resolved tool caller.
 *
 * - `operator` → ability from the role threaded at connect time (playground is
 *   admin-gated; the role is DB-fresh from `requireCanApi`).
 * - `api-key`  → **admin** ability, but only when the grant literally carries
 *   the builder's `requireCapability` (granting `management` is itself an
 *   admin-only act, so the capability conveys admin authority over the
 *   management commands). Capability filtering already keeps these tools out
 *   of a non-privileged grant's surface; this is the defense-in-depth gate.
 * - `oauth` / absent → deny. A management server misconfigured as `none`-auth
 *   (actor absent) therefore fails safe.
 */
export function authzFromActor(
  actor: ToolCallerActor | null | undefined,
  opts?: { requireCapability?: Capability },
): AuthzContext {
  if (!actor) {
    throw new AuthzError("manage", "all", "no authenticated actor for management tools");
  }
  switch (actor.kind) {
    case "operator":
      return makeAuthzContext({
        actorKind: "operator",
        actorRef: actor.userId,
        ability: abilityForRole(actor.role),
      });
    case "api-key": {
      const required = opts?.requireCapability;
      if (required && !(actor.capabilities ?? []).includes(required)) {
        throw new AuthzError(
          "manage",
          "all",
          `this grant does not carry the '${required}' capability`,
        );
      }
      return makeAuthzContext({
        actorKind: "api-key",
        actorRef: actor.apiKeyId,
        ability: abilityForRole("admin"),
      });
    }
    default:
      throw new AuthzError(
        "manage",
        "all",
        `actor kind "${actor.kind}" is not supported by management tools`,
      );
  }
}
