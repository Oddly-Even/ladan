---
name: auth-conventions
description: Use when editing anything under src/lib/auth/**, src/app/api/**, src/app/actions/**, or src/app/mcp/**, or when adding/changing authentication, API keys, OAuth, session cookies, or bearer tokens. Covers the three caller surfaces (operator UI, REST, MCP), the MCP auth modes (api_key / oauth / none), and the `bun run mcp:sync` workflow for `.mcp.json`.
---

# Auth conventions

Ladan has **three distinct caller surfaces**. Each has one canonical gate helper. Do not invent new ones.

| Surface                                   | Gate helper                                                              | On failure                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Operator UI (`src/app/[locale]/(app)/**`) | `requireSession()` from `@/lib/auth/session`                             | `redirect("/login")`                                                               |
| REST (`src/app/api/**`)                   | `requireSessionApi()` from `@/lib/auth/session`                          | returns `{ session, denied }`; if `denied` is non-null, return it as the response  |
| MCP (`src/app/mcp/[slug]/route.ts`)       | `resolveMcpServerForRequest(slug, request)` from `@/lib/mcp/mcp-servers` | returns a typed failure; route handler maps it to `WWW-Authenticate` per OAuth 2.1 |

`requireSessionApi` also returns 403 `must_change_credentials` when the operator hasn't completed `/login/change-credentials` — do not bypass.

## MCP auth modes (`mcp_server.auth_mode`)

Per-server discriminator chosen at creation. Stored as plain `text` (TS-level enum only — no DDL when adding a mode).

| Mode      | Bearer required            | Caller identity in `ctx.caller`    | Audit `actor_kind` |
| --------- | -------------------------- | ---------------------------------- | ------------------ |
| `api_key` | `api_key` cleartext        | `null`                             | `api-key`          |
| `oauth`   | JWT signed by OAUTH_ISSUER | `CallerIdentity` from `sub`/claims | `mcp-user`         |
| `none`    | none — endpoint is public  | `null`                             | `anonymous`        |

`none` mode short-circuits in `resolveMcpServerForRequest` before any header read. Intended for local dev and intentionally-public tool surfaces; the route still writes `mcp.tool.call` audit rows with `actor_kind='anonymous'` and `actor_ref=<mcp_server.id>` so per-server activity stays joinable. `required_scopes` is meaningless for `none` (and for `api_key`).

The dialog at `/mcp-servers` (and `/api/mcp-servers`) accepts any of the three. The detail page only renders the grants panel for `api_key` rows (every active mcp-surface grant authorizes there).

## Authorization context (commands shared by UI + MCP)

Operator operations run through a transport-agnostic **command layer** (`src/lib/commands/**`) that both the web UI and the management MCP server call. A command authorizes via an `AuthzContext` (`src/lib/auth/authz-context.ts`) — `actorKind` + `actorRef` + a CASL `ability` + `require(action, subject)` — instead of reaching for the ambient session. Build it per surface:

| Surface    | Builder                                        | Actor                                                   |
| ---------- | ---------------------------------------------- | ------------------------------------------------------- |
| Web action | `authzFromSession()` (in `authz.ts`)           | `operator` + role from the DB (redirects if no session) |
| MCP tool   | `authzFromActor(ctx.actor)` (in authz-context) | `operator` (playground) / `api-key` (admin) — see below |

`authz.require(...)` throws `AuthzError` (not a redirect); the MCP builder maps it to an `isError` result, the action lets it surface. RBAC is the same `abilityForRole` matrix as `requireCan`.

**Management admin authority.** `ctx.actor` is threaded onto `ToolContext` by the `/mcp/{slug}` route (api_key → `{kind:"api-key", capabilities}`, oauth → `{kind:"oauth"}`, none → `null`) and by the playground (`{kind:"operator"}`). `authzFromActor(actor, { requireCapability: "management" })` grants an `api-key` actor admin authority **only when the grant literally carries the explicit-only `management` capability** (a `null` capability scope never confers it; same pattern for `openwebui_admin`). `oauth` and a missing actor are **denied** (so a `none`-auth management server fails safe). Do not attach the `management` template to a `none`-auth server.

## API keys (`src/lib/auth/api-keys.ts`)

- Cleartext is returned **exactly once** at creation (`mintBearer()`); after that only the argon2 hash + 4-char preview persist.
- Lookup is two-stage: indexed equality on `tokenLookupPrefix` (first 12 chars of cleartext), then argon2 verify of the surviving rows. Empty-prefix rows are the legacy-migration fallback bucket.
- There is **no server axis**: any `api_key`-mode endpoint accepts any grant whose `surfaces` include `mcp`. A grant's reach is `surfaces` × collection ceiling (`api_key_collection`) × capability ceiling (`capabilityScope`) × end-user plane. See `src/lib/auth/surfaces.ts` and docs/access-model.md.
- Surfaces: `mcp` (the /mcp endpoints + OpenAPI projection), `rest` (uploads + push sources), `provisioning` (exclusive), `chat` (internal, completion endpoints, exclusive).
- Use `setApiKeyScope()` to change scope — every axis is a full replace when provided.
- Revocation: set `revokedAt`. `resolveApiKey` filters revoked rows out.
- `lastUsedAt` is touched fire-and-forget on resolve, debounced ≥1/min in the WHERE clause. Failures are swallowed — it's a hint, not an invariant.

## OAuth (`src/lib/auth/oauth/**`)

- **Issuer-agnostic, OAuth 2.1.** Verifier (`verify.ts`) is a pure function: caller resolves effective scopes via `resolveEffectiveScopes()` and passes them in.
- Per-server `required_scopes` is **tri-state** (see `resolve-scopes.ts`):
  - `NULL` → inherit `OAUTH_DEFAULT_SCOPES`
  - `[]` → explicit "no scope check"
  - `[...]` → **replaces** the default (NOT additive)
- Errors are typed `OAuthVerificationError`; map via `httpStatusForCode()` (401 vs 403) plus a `WWW-Authenticate` header. `insufficient_scope` is the only 403.
- Allowed JWT algorithms: `RS256, ES256, PS256, EdDSA`. JWKS fetched via `getJwks` with the cached discovery in `discovery.ts`.
- OAuth tokens have **no in-band revocation** in Ladan — relies on JWT `exp`. Do not add a denylist without designing eviction.
- `audience` is per-resource: `${PUBLIC_BASE_URL}/mcp/${slug}` (unless deployment sets `audienceOverride`).
- OAuth-mode MCP requests **bypass the hot-session cache** in `src/app/mcp/[slug]/route.ts` so each tool call sees its own `ctx.caller`. Do not "optimize" that away.

## Session cookie (`src/lib/auth/session.ts`)

- Cookie name: `ladan_session`. Body is AES-256-GCM-encrypted JSON via `src/lib/crypto/encryption.ts` (same key that wraps provider API keys — no separate crypto surface).
- Issuer is `"local"` (username/password) or `"oidc"` (IdP-provisioned via `src/lib/auth/oidc.ts`).
- Default max age 7 days. Re-encode on issuer login; do not extend in place.
- Never read the raw cookie — go through `getSession()` / `decodeSession()`.

## Bearer crypto (`src/lib/auth/bearer.ts`)

- Single source for argon2id. Cost params (`memoryCost: 1<<14`, `timeCost: 2`) are tuned for per-tool-call latency — do **not** fork or re-tune in a feature branch.
- `mintBearer()` produces a 32-byte base64url token + hash + 4-char preview.
- `hashPassword`/`verifyPassword` are aliases of `hash`/`verify` over the same cost params. We deliberately do not grow a second password scheme.

## `.mcp.json` sync (`scripts/sync-mcp-json.ts`)

`bun run mcp:sync` regenerates the repo-root `.mcp.json` from the DB's `mcp_server` rows so a host like Claude Code points at the live set of slugs.

- URLs derive from `PUBLIC_BASE_URL`, but `host.docker.internal` is rewritten to `localhost`: the devcontainer sets that hostname for sibling containers, while `.mcp.json` is consumed host-side where it doesn't resolve.
- Existing entries keep their `Authorization` header (api_key cleartext is unrecoverable from the argon2 hash — preserve, don't re-mint).
- New `api_key`-mode rows → mints an mcp-surface key (`name: "mcp.json sync (<slug>)"`, `surfaces: ["mcp"]`) and writes the cleartext bearer. Privileged templates (management, openwebui-models) get the matching explicit-only capability — without it the synced entry resolves to an empty tool surface.
- New `oauth`-mode rows → writes `Bearer TODO-replace-with-oauth-access-token` plus a stderr warning; OAuth bearer acquisition can't be scripted.
- New `none`-mode rows → entry with empty `headers: {}`. No bearer.
- Rows in `.mcp.json` but not in DB → kept with a warning; `--prune` drops them.

Flags: `--prune`, `--dry-run` (prints to stdout, no mint), `--file <path>`.

When adding a new auth mode, update both `buildAuthColumns` in `mcp-servers.ts` and the per-mode branch in this script — they're the two places that translate "what kind of credential does this server need?" into a concrete `.mcp.json` entry.

## Don't / Do

- ❌ `Bearer ADMIN_SECRET` shortcuts — the legacy admin-guard was deleted. Scripts log in via `POST /api/auth/login` and carry the session cookie.
- ❌ Hand-rolled bearer verification — always go through `resolveApiKey()` or `verifyJwt()`.
- ❌ Adding a route to `src/app/api/**` without a `requireSessionApi()` call at the top. Even GET-only listings are session-gated.
- ✅ When adding a new MCP server with custom scopes, use `resolveEffectiveScopes(server.requiredScopes, deploymentConfig.defaultScopes)` to compute the gate — both the verifier and the PRM endpoints must agree, or clients will hit `insufficient_scope` after a successful PRM lookup.
- ✅ When you need caller identity in an MCP tool, read `ctx.caller` from the `ToolContext`. It's `null` for api_key servers (no per-request identity) and the verified `CallerIdentity` for OAuth servers.
- ✅ For a **privileged** MCP tool (one that mutates operator state, e.g. the management server), don't read `ctx.caller` — build an `AuthzContext` from `ctx.actor` via `authzFromActor(...)` and call a command in `src/lib/commands/**`. That's the same command the web action calls, so authz + audit can't drift.
