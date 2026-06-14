/**
 * Authorization gates — the RBAC layer on top of the binary authentication
 * gates in `session.ts`. Two call surfaces, mirroring the two auth gates:
 *
 *   - `requireCan(action, subject)`     — server components / server actions
 *     (wraps `requireSession()`; redirects on deny, like the auth gate).
 *   - `requireCanApi(action, subject)`  — REST route handlers
 *     (wraps `requireSessionApi()`; returns a `denied` NextResponse on deny).
 *
 * The role is resolved **authoritatively from the DB** on each call (one
 * indexed PK lookup via `loadUserById`), deliberately NOT read from the
 * session cookie: the cookie lives for 7 days, so a cookie-cached role would
 * keep a just-demoted operator privileged until their session expired. The
 * same lookup re-checks `disabledAt`, so disabling a user takes effect
 * immediately too.
 */
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { requireSession, requireSessionApi } from "@/lib/auth/session";
import { loadUserById, type UserPublic } from "@/lib/auth/users";
import { abilityForRole, type Action, type AppAbility, type Subject } from "@/lib/auth/rbac";
import { makeAuthzContext, type AuthzContext } from "@/lib/auth/authz-context";
import { type DomainScope, resolveDomainScope, UNSCOPED } from "@/lib/auth/domain-scope";

/**
 * Resolve the current operator + their ability. Redirects to /login when the
 * session's user row is missing or disabled (defense-in-depth beyond the
 * cookie check the proxy already did).
 */
export async function authorize(): Promise<{
  user: UserPublic;
  ability: AppAbility;
  scope: DomainScope;
}> {
  const session = await requireSession();
  const user = await loadUserById(session.userId);
  if (!user || user.disabledAt) redirect("/login");
  return { user, ability: abilityForRole(user.role), scope: await resolveDomainScope(user) };
}

/**
 * The current operator's domain scope, for server-component pages that read
 * collections/sources directly (they have no `requireCan` of their own — auth
 * is gated once at the (app) layout). Redirects to /login on a missing/disabled
 * session, like `authorize`. Pass the result to the scope-aware list/load
 * helpers in `src/lib/providers/**`.
 */
export async function currentDomainScope(): Promise<DomainScope> {
  return (await authorize()).scope;
}

/**
 * Server-component / server-action gate. Redirects home on deny — the UI
 * hides whatever the operator can't do, so a denial here is a defensive
 * backstop, not the primary UX.
 */
export async function requireCan(action: Action, subject: Subject): Promise<UserPublic> {
  const { user, ability } = await authorize();
  if (!ability.can(action, subject)) redirect("/");
  return user;
}

/**
 * Web-view adapter into the transport-agnostic command layer. Resolves the
 * operator authoritatively from the DB (redirecting to /login on a missing or
 * disabled session, like `requireCan`) and packages them as an `AuthzContext`
 * the commands in `src/lib/commands/**` consume. The MCP view builds the same
 * shape from its caller via `authzFromActor`.
 */
export async function authzFromSession(): Promise<AuthzContext> {
  const { user, ability, scope } = await authorize();
  return makeAuthzContext({ actorKind: "operator", actorRef: user.id, ability, scope });
}

/**
 * REST adapter into the command layer. Like `authzFromSession` but returns the
 * `{ value, denied }` shape (401 JSON on a missing/disabled session) instead of
 * redirecting, so route handlers that route through a command (rather than
 * calling a service directly) get a scoped `AuthzContext`.
 */
export async function authzFromSessionApi(): Promise<{
  authz: AuthzContext | null;
  denied: NextResponse | null;
}> {
  const { session, denied } = await requireSessionApi();
  if (denied) return { authz: null, denied };
  const user = await loadUserById(session!.userId);
  if (!user || user.disabledAt) {
    return {
      authz: null,
      denied: NextResponse.json({ error: "unauthenticated" }, { status: 401 }),
    };
  }
  return {
    authz: makeAuthzContext({
      actorKind: "operator",
      actorRef: user.id,
      ability: abilityForRole(user.role),
      scope: await resolveDomainScope(user),
    }),
    denied: null,
  };
}

/**
 * REST gate. Returns the same `{ value, denied }` shape as
 * `requireSessionApi` so route handlers can `if (denied) return denied;`.
 * 403 on insufficient role, 401 if the session's user vanished.
 */
export async function requireCanApi(
  action: Action,
  subject: Subject,
): Promise<{ user: UserPublic | null; scope: DomainScope; denied: NextResponse | null }> {
  const { session, denied } = await requireSessionApi();
  if (denied) return { user: null, scope: UNSCOPED, denied };

  const user = await loadUserById(session!.userId);
  if (!user || user.disabledAt) {
    return {
      user: null,
      scope: UNSCOPED,
      denied: NextResponse.json({ error: "unauthenticated" }, { status: 401 }),
    };
  }
  if (!abilityForRole(user.role).can(action, subject)) {
    return {
      user: null,
      scope: UNSCOPED,
      denied: NextResponse.json({ error: "forbidden" }, { status: 403 }),
    };
  }
  return { user, scope: await resolveDomainScope(user), denied: null };
}
