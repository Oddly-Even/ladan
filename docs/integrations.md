# Integrations and authentication model

## Integration pattern: Ladan is the front of house

Ladan is the main entrance for knowledge: you create and assemble it here (collections, sources, crawls, datasets), and from here you provision it outward to the chat clients your team already uses. Knowledge lives in Ladan and is exposed to integrations, not the other way around. An integration (OpenWebUI, Eneo) is a consumer of a Ladan grant, never a place where knowledge is authored.

`/integrations` is the hub every "connect a chat" affordance (the setup wizard's
terminal step, the overview chain strip, the Access zero-state) lands on: one
card per configured chat integration with its connection status, plus the direct
MCP-client path (Claude, Cursor, custom agents), which needs no pairing — a
grant's endpoint URL and key are enough. `Source:`
`src/app/[locale]/(app)/integrations/page.tsx`.

The set of available integrations lives in one registry
(`src/lib/integrations/registry.ts`): a descriptor per vendor (key, display
name, hub page, connection lister, and a `serviceAdapter`). The hub cards,
Översikt's chain state, the morning brief's tool label, Flöde's tools lane,
and the service builder's Destination step all derive from it, so adding
integration #3 means one new descriptor plus its own vendor module — not a
sweep across the chain surfaces. The service adapter
(`src/lib/integrations/service-adapter.ts`) is the vendor contract for the
service journey: destination discovery, optional user-surface discovery, a
`userSurface` requirement declaration, launch-target resolution, and
access-boundary guidance. Both Eneo (`src/lib/eneo/service-adapter.ts`) and
OpenWebUI (`src/lib/openwebui/service-adapter.ts`) implement it.

For OpenWebUI this splits into a one-time connection setup and the actual exposure:

- **Connection setup** (`/integrations/openwebui`): the connection bootstrap, run automatically when the connection is created. It mints one callback key, pushes the file bridge + its valves, enables forwarded user-info headers, and installs the curated knowledge slash-commands (toggled per connection under Edit content). It also optionally provisions a model-administration endpoint (`openwebui-models`, on by default). Setup does **not** expose any MCP endpoint connection-wide. See [OpenWebUI](./openwebui.md).
- **Per-grant provisioning** (the goal funnel and the grant detail page): the only way Ladan tools reach a model. It mints a grant scoped to one knowledge space and binds it to a single OpenWebUI model preset, creating that model if needed and seeding it from the curated content (a tool-aware system prompt + starter chips) so it is turnkey. The grant is the model's bearer. See [Access model](./access-model.md).

The old connection-wide exposure (and the "Knowledge Assistant" preset it created) was removed in favor of per-grant provisioning: binding a knowledge space to a specific model is the funnel's job, scoped to that space. Eneo provisioning binds a grant to a space the same way (the seam exists; see [Eneo](./eneo.md)).

### Keeping a provisioned target in sync

Provisioning is a one-time push: it copies the grant's reachable endpoints, exposed tools, and (for OpenWebUI) steering prompt + starter chips to the target at the moment you provision. Editing the grant afterwards (its collections, capabilities, or surfaces) does **not** re-push, so the downstream model/space silently goes stale. To surface that, each provision records a `provisioned_fingerprint` on `grant_target_binding` — a hash of exactly the grant-derived inputs it pushed. The grant detail page recomputes the fingerprint from the grant's current state on load; when it differs, the provision panel shows an "out of date" nudge with a one-click **Sync changes** button. Sync re-runs the provisioner against the same recorded target (model/space/assistant), so it re-installs the bearer, rebinds the tool servers to exactly the endpoints the grant now reaches, and refreshes the steering prompt — then re-records the fingerprint so the nudge clears. It never creates a new model/space. The same is exposed over the management MCP as `get_provision_drift` (read: `{ provisioned, stale }`) and `sync_grant_provisioning`. `Source:` [`src/lib/grants/provision-fingerprint.ts`](../src/lib/grants/provision-fingerprint.ts), [`src/lib/commands/provisioning.ts`](../src/lib/commands/provisioning.ts).

## Authentication model

Three independent auth surfaces. Don't confuse them:

- **Operator session** gates the operator UI and `/api/*` admin REST routes. Backed by a `user` row (argon2id `passwordHash` for `source='local'`, or an OIDC upsert for `source='idp'`). `POST /api/auth/login` sets a signed encrypted cookie, and subsequent requests carry it. The deployment ships seeded with one bootstrap user (`admin` / `admin`, `mustChangeCredentials=true`). First login is force-redirected to `/login/change-credentials`. Optional OIDC adds a "Sign in with IdP" button when `OAUTH_CLIENT_ID` + `OAUTH_CLIENT_SECRET` are set.
- **API keys** (Access grants) are the bearer credential for machine integrations, over `Authorization: Bearer <api_key>`. Where a key is valid is its `surfaces` set: `mcp` (every `api_key`-mode MCP endpoint plus its OpenAPI projection) or `rest` (upload staging `/api/uploads` + push data sources). The api_key is also the **scoping primitive**: a key narrows which collections and which capability bundles it reaches, enforced at the per-request MCP build, so the MCP wire and the OpenAPI projection inherit it (see [Access model](./access-model.md) and [Caller-scoped API keys](./mcp-servers.md#caller-scoped-api-keys-collections--capabilities)). There is no per-endpoint key scoping: any mcp-surface grant reaches any `api_key`-mode endpoint, clamped to its own ceiling. Mint them in the `/api-keys` UI or via `bun run cli`. Plaintext is shown exactly once at creation. API keys are independent of operator sessions.
- **`/mcp/{slug}` authenticates per the server's `auth_mode`**: `api_key` (an `api_key` row's bearer: prefix-indexed lookup, argon2-verified, then scope-clamped), `oauth` (a JWT validated against `OAUTH_ISSUER`), or `none` (open, no bearer). Operator sessions are **never** valid for `/mcp/{slug}`.

For OAuth-mode MCP servers, see [OAuth resource-server setup](./oauth.md). For the server-vs-key mental model, see [Servers, keys, and scope](./mcp-servers.md#servers-keys-and-scope-the-mental-model).

### Navigating grants (origin, group, tags)

Integrations mint grants in bulk, so the `/api-keys` list is organized rather than flat:

- **Origin** records who minted a grant: `manual` (operator UI/REST/MCP), `eneo`, `openwebui`, `completion-endpoint` (the grant a quickstart chat owns). Every grant has one. It is a filter facet and a "group by" axis.
- **Group** is a single bucket a grant belongs to: the parent object, e.g. an Eneo assistant/space, an OpenWebUI/Eneo connection label, or a completion endpoint's name. The list collapses grants under their group by default. `null` ⇒ Ungrouped.
- **Tags** are freeform labels (filter facets), stored as `resource_tag` rows (`resourceType='api_key'`).

The minting path sets origin (and group where a parent exists); operators edit group + tags on the grant detail page (`/api-keys/{id}`), and integrations can set them at create time. The list view filters/paginates server-side. `Source:` [`src/lib/auth/api-keys.ts`](../src/lib/auth/api-keys.ts), [`src/app/[locale]/(app)/api-keys/page.tsx`](<../src/app/[locale]/(app)/api-keys/page.tsx>).

### One grant, many knowledge bases, any plane

A grant is the whole "share a knowledge MCP" object. It already spans multiple collections (the collection ceiling is a set), and the transport it points at is the endpoints wired to those collections (each collection's paired knowledge endpoint at minimum), so the same grant is consumed by many planes at once: Claude Code, opencode, a custom agent, or a paired chat platform. There is no separate "MCP" entity to create. Pick the knowledge bases in the grant wizard, choose what the client can do, and hand out the result.

The grant detail page resolves this for the operator. Given the grant's collections, it shows every endpoint whose template parameters reference one of them (the paired endpoint per collection, plus any operator-built endpoint that groups several). The Connect panel surfaces:

- the one-time bearer (shown once after create or rotate),
- the MCP endpoint URL(s) and OpenAPI tool-server URL(s),
- a paste-ready, client-agnostic config snippet in the standard `mcpServers` shape (`{ "<name>": { "type": "http", "url": "...", "headers": { "Authorization": "Bearer ..." } } }`) that any MCP client reads.

To put the same knowledge base into a chat platform instead, provision a grant to an [Eneo](./eneo.md) space/assistant, or to an [OpenWebUI](./openwebui.md) model. A grant for Claude Code and a grant provisioned to the chat platform reach the same collections through the same endpoint.

`Source:` [`src/lib/mcp/grant-connections.ts`](../src/lib/mcp/grant-connections.ts), [`src/app/[locale]/(app)/api-keys/[id]/_components/api-key-connect-panel.tsx`](<../src/app/[locale]/(app)/api-keys/[id]/_components/api-key-connect-panel.tsx>).

## Operator roles (RBAC)

Operator accounts carry one of three roles, enforced with [CASL](https://casl.js.org). The role lives on `user.role` and defaults to `admin`, so existing accounts keep full access across an upgrade.

| Role     | Knowledge (Collections, Sources) | Observability (Health, Audit log) | Admin (Providers, Users, API keys, MCP servers) |
| -------- | -------------------------------- | --------------------------------- | ----------------------------------------------- |
| `admin`  | full                             | read                              | full                                            |
| `editor` | full                             | read                              | none                                            |
| `viewer` | read                             | read                              | none                                            |

Enforcement is **authoritative from the database on every request**. The role is never trusted from a cookie:

- **Server components and actions** call `requireCan(action, subject)`. A denied check redirects home.
- **REST routes** call `requireCanApi(action, subject)`, returning `403` (wrong role) or `401` (missing/disabled user).
- **The operator UI** gates navigation and controls through a client `AbilityProvider`, so a viewer never sees the Providers or Users sections.

Both server gates re-check `user.disabledAt`, so disabling an account takes effect immediately. Assign roles on a user's detail page (`setUserRoleAction`, audited as `admin.user.set_role`). The form blocks editing your own role, blocks demoting the **last admin**, and is read-only for IdP-sourced users (whose role derives from IdP scopes).

Source: `src/lib/auth/rbac.ts` (role/ability matrix), `src/lib/auth/authz.ts` (gates).

## Launching to end users (launch kit)

End users never see Ladan — they meet it as "the assistant" inside their chat platform, and adoption hinges on someone telling them what that assistant knows. Each grant's detail page generates a **launch kit** for exactly that: a plain-language one-pager ("Din assistent kan nu svara på frågor om X, Y och Z — prova att fråga …") for the intranet or launch email, plus a one-line banner text for the platform's announcement surface. Both are built from the grant's reachable knowledge spaces — the operator-authored audience descriptions and example questions on each collection plus live stats — in the organization's language, and stay vendor-neutral (they never name the host platform). The same per-space records back the always-on `what_i_can_help_with` tool, so what you announce and what the assistant says about itself can't drift.

Source: `src/lib/mcp/launch-kit.ts`, `src/lib/mcp/tools/describe-scope.ts`.

## Integrating with an upstream host

Ladan is single-tenant per deployment. A multi-tenant upstream host still shares one Ladan instance across its tenants: the host holds one operator-minted API key and proxies create/edit/delete calls on its users' behalf, enforcing tenant + space isolation on its own side via a small ownership map. Ladan stores no upstream-side identifiers.

**Endpoints an upstream host typically calls:**

- `POST /api/collections`: creates a Collection AND its **paired knowledge MCP endpoint** (slug `knowledge-<collection-slug>`, scoped to exactly that collection) in one transaction. With an operator session, the response is `{ collection, mcpServer: { id, slug, name, templateId, parameterValues, mcpEndpoint, createdAt } }`; grant access by minting an api_key with that collection in its ceiling (the management `create_api_key`, or the `/api-keys` UI).
- `DELETE /api/collections/{slug}`: deletes the Collection and its paired knowledge endpoint in one transaction. Endpoints the operator wired the collection into by hand persist (their materialization drops the now-unresolvable slug per request).
- `GET /api/mcp-servers`: list every server in the deployment (metadata only). Used for diagnostics + reconnect.
- `POST /api/mcp-servers`: generic template-backed provisioning. Call with `templateId: "file-workbench"` and full `parameterValues` (embedding model id, completion model id, etc.) to mint a per-tenant file-workbench server.
- `POST /api/api-keys/{id}/rotate` (admin REST): recovery path when the host loses a stored grant bearer. Returns a fresh plaintext. The old bearer is rejected on the next call.
