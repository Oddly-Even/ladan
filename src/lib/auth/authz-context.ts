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

/**
 * The acting principal behind an MCP tool call. Populated by the `/mcp/{slug}`
 * route (wire) or the playground connection (in-process) onto `ToolContext`.
 * `oauth` is carried for audit/forward-compat but rejected by the management
 * authz path in v1 (no sub→user→role mapping yet).
 */
export type ToolCallerActor =
  | { kind: "operator"; userId: string; role: UserRole }
  | { kind: "api-key"; apiKeyId: string }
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
  /** Throw `AuthzError` unless the ability allows `action` on `subject`. */
  require(action: Action, subject: Subject): void;
};

export function makeAuthzContext(input: {
  actorKind: AuthzContext["actorKind"];
  actorRef: string | null;
  sessionRef?: string | null;
  ability: AppAbility;
}): AuthzContext {
  return {
    actorKind: input.actorKind,
    actorRef: input.actorRef,
    sessionRef: input.sessionRef ?? null,
    ability: input.ability,
    require(action, subject) {
      if (!this.ability.can(action, subject)) throw new AuthzError(action, subject);
    },
  };
}

/**
 * Build an `AuthzContext` for the MCP view from the resolved tool caller.
 *
 * - `operator` → ability from the role threaded at connect time (playground is
 *   admin-gated; the role is DB-fresh from `requireCanApi`).
 * - `api-key`  → **admin** ability. Granting a key access to the management
 *   server is itself an admin-only act, so the key carries admin authority over
 *   the management commands. This is the documented "admin API key".
 * - `oauth` / absent → deny. A management server misconfigured as `none`-auth
 *   (actor absent) therefore fails safe.
 */
export function authzFromActor(actor: ToolCallerActor | null | undefined): AuthzContext {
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
    case "api-key":
      return makeAuthzContext({
        actorKind: "api-key",
        actorRef: actor.apiKeyId,
        ability: abilityForRole("admin"),
      });
    default:
      throw new AuthzError(
        "manage",
        "all",
        `actor kind "${actor.kind}" is not supported by management tools`,
      );
  }
}
