/**
 * Operator role-based access control (RBAC).
 *
 * Ladan is single-tenant, so this is a deliberately small, **static** role
 * model — a fixed action × subject matrix. It is built on CASL
 * (`@casl/ability`) so the same ability object enforces the server-side gates
 * (`src/lib/auth/authz.ts`) and drives client-side UI show/hide
 * (`@casl/react`).
 *
 * `scoped_editor` is a departmental least-privilege tier: at the CASL layer it
 * carries the same Collection/Source verbs as `editor`, but its authority is
 * **row-scoped to the operator's domains** (`dept:*` collection tags) by a
 * separate deny-by-default mechanism in `src/lib/auth/domain-scope.ts` — CASL
 * opens the door, the domain scope bounds which collections it reaches. This is
 * least-privilege *administration* within one org, not multi-tenancy; `admin`
 * stays unconditionally unscoped (break-glass).
 *
 * `USER_ROLES` is the single source of truth: the `user.role` column enum in
 * `src/lib/db/schema.ts` imports it, so the DB and the ability builder can
 * never drift.
 */
import { AbilityBuilder, createMongoAbility, type MongoAbility } from "@casl/ability";

export const USER_ROLES = ["admin", "editor", "viewer", "scoped_editor"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export function isUserRole(value: unknown): value is UserRole {
  return typeof value === "string" && (USER_ROLES as readonly string[]).includes(value);
}

/**
 * Actions follow CASL convention: `manage` is the wildcard ("any action").
 * The CRUD verbs map onto REST mutations and the matching server actions.
 */
export type Action = "manage" | "read" | "create" | "update" | "delete";

/**
 * Coarse subjects — one per administrable resource family, not per DB row.
 * `Health` and `AuditLog` are read-only observability surfaces. `all` is the
 * CASL wildcard subject used to grant admins everything.
 */
export type Subject =
  | "Collection"
  | "Source"
  // Provider covers provider credentials AND the embedding/completion/rerank
  // models registered under them — they are co-administered (all admin-only)
  // and live on the same /providers surface, so one subject keeps the model
  // simpler with zero authz difference.
  | "Provider"
  | "User"
  | "ApiKey"
  | "McpServer"
  // Published inference surface (a completion model + attached MCP servers,
  // exposed for public chat). Admin-only via the `all` wildcard — it pins a
  // paid model behind a public endpoint, so like Provider/McpServer it's
  // managed by admins only.
  | "CompletionEndpoint"
  // Eval / feedback harness. Admin-only (manage via the `all` wildcard) — it
  // can trigger LLM-judge spend and exposes retrieval internals, so editors/
  // viewers get no access, like Provider and McpServer.
  | "Evaluation"
  // Knowledge-gap analytics (the /insights surface + the gap mining output).
  // Readable by every operator role (it surfaces what the knowledge base
  // answers poorly), but only admins change a cluster's triage status.
  | "Insights"
  | "Health"
  | "AuditLog"
  // Platform-storage / hosting-cost meter (the `/usage` page + the
  // /api/admin/storage endpoint). Admin-only via the `all` wildcard — infra
  // cost is business-sensitive and the endpoint feeds a central billing
  // control plane, so editors/viewers get nothing, like Provider.
  | "Usage"
  | "all";

export type AppAbility = MongoAbility<[Action, Subject]>;

/**
 * Build the ability for a role. Mirrors the capability matrix in the plan:
 *   - admin  → everything
 *   - editor → full CRUD on knowledge (collections, sources) + read observability
 *   - viewer → read-only on knowledge + observability
 * Editor/viewer get NO access to provider credentials, models, users, API
 * keys, or MCP servers — those manage secrets and access, so they are
 * admin-only (including the read paths that expose `*_preview` plaintext).
 */
export function defineAbilityFor(role: UserRole): AppAbility {
  const { can, build } = new AbilityBuilder<AppAbility>(createMongoAbility);

  switch (role) {
    case "admin":
      can("manage", "all");
      break;
    case "editor":
      can(["read", "create", "update", "delete"], ["Collection", "Source"]);
      can("read", ["Health", "AuditLog", "Insights"]);
      break;
    case "scoped_editor":
      // Same knowledge verbs as `editor`, but row-scoped to the operator's
      // `dept:*` domains by `src/lib/auth/domain-scope.ts`. Deliberately NO
      // deployment-global observability (Health/AuditLog/Insights) — those
      // aggregate across every domain and would leak foreign-domain activity.
      can(["read", "create", "update", "delete"], ["Collection", "Source"]);
      break;
    case "viewer":
      can("read", ["Collection", "Source", "Health", "AuditLog", "Insights"]);
      break;
  }

  return build();
}

// Abilities are pure functions of the role, so the three of them are built
// once and reused. (`build()` allocates rule-index structures we don't want
// to recompute on every request.)
const ABILITY_CACHE = new Map<UserRole, AppAbility>();

export function abilityForRole(role: UserRole): AppAbility {
  let ability = ABILITY_CACHE.get(role);
  if (!ability) {
    ability = defineAbilityFor(role);
    ABILITY_CACHE.set(role, ability);
  }
  return ability;
}
