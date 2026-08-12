# Integrations and authentication model

## Integration pattern: Ladan is the front of house

Ladan is the main entrance for knowledge: you create and assemble it here (collections, sources, crawls, datasets), and from here you provision it outward to the chat clients your team already uses. Knowledge lives in Ladan and is exposed to integrations, not the other way around. An integration (OpenWebUI, Eneo) is a consumer of a Ladan grant, never a place where knowledge is authored.

`/integrations` is the hub every "connect a chat" affordance (the setup wizard's
terminal step, the overview chain strip) lands on: one card per configured chat
integration with its connection status, plus the direct MCP-client path (Claude,
Cursor, custom agents), which needs no pairing — a channel's runtime URL and its
bearer are enough. `Source:`
`src/app/[locale]/(app)/integrations/page.tsx`.

The set of available integrations lives in one registry
(`src/lib/integrations/registry.ts`): a descriptor per vendor (key, display
name, hub page, connection lister, and a `serviceAdapter`). The hub cards,
Översikt's chain state, the morning brief's tool label, Flöde's unbound-
connection list, and the service builder's Destination step all derive from it,
so adding
integration #3 means one new descriptor plus its own vendor module — not a
sweep across the chain surfaces. The service adapter
(`src/lib/integrations/service-adapter.ts`) is the vendor contract for the
service journey: destination discovery, optional user-surface discovery, a
`userSurface` requirement declaration, launch-target resolution, and
access-boundary guidance. Both Eneo (`src/lib/eneo/service-adapter.ts`) and
OpenWebUI (`src/lib/openwebui/service-adapter.ts`) implement it.

For OpenWebUI this splits into a one-time connection setup and the actual exposure:

- **Connection setup** (`/integrations/openwebui`): the connection bootstrap, run automatically when the connection is created. It mints one callback key, pushes the file bridge + its valves, enables forwarded user-info headers, and installs the curated knowledge slash-commands (toggled per connection under Edit content). Model administration needs no provisioning: every connection serves its admin tools at the derived `/mcp/openwebui-admin/{connectionId}` mount. Setup does **not** expose any MCP endpoint connection-wide. See [OpenWebUI](./openwebui.md).
- **Service publication** (the service builder's Destination step): the only way Ladan tools reach a model. Publishing a service with an OpenWebUI destination mints the channel's own grant and binds it to a single OpenWebUI model preset, creating that model if needed and seeding it from the curated content (a tool-aware system prompt + starter chips) so it is turnkey. The grant is the model's bearer, and the installed tool server is the channel's runtime URL. See [Access model](./access-model.md).

The old connection-wide exposure (and the "Knowledge Assistant" preset it created) was removed in favor of per-channel provisioning: binding a knowledge space to a specific model is the service publish's job, scoped to that service. Eneo provisioning binds a channel to a space the same way (see [Eneo](./eneo.md)).

### Keeping a provisioned target in sync

Provisioning is a one-time push: it copies the channel's runtime URL, exposed tools, the steering prompt, and (for OpenWebUI only) starter chips to the target at the moment you publish. Eneo gets the steering prompt only when the publication targets an assistant. Editing the service afterwards (its knowledge spaces or capabilities) does **not** re-push, so the downstream model/space silently goes stale. To surface that, each provision records a `provisioned_fingerprint` on `grant_target_binding` — a hash of exactly the grant-derived inputs it pushed. The service page recomputes the fingerprint on load: a stale channel surfaces as `channelOutOfSync` in the service lifecycle, and the channel card offers a one-click **Sync**. Sync re-runs the provisioner against the same recorded target (model/space/assistant), so it re-installs the bearer, rebinds the tool server, and refreshes the steering prompt — then re-records the fingerprint so the nudge clears. It never creates a new model/space. The same is exposed over the management MCP as `get_provision_drift` (read: `{ provisioned, stale }`) and, for a service channel, `sync_service_channel`. `sync_grant_provisioning` covers standalone grants only and rejects a grant a service owns. `Source:` [`src/lib/grants/provision-fingerprint.ts`](../src/lib/grants/provision-fingerprint.ts), [`src/lib/commands/provisioning.ts`](../src/lib/commands/provisioning.ts), [`src/lib/services/lifecycle.ts`](../src/lib/services/lifecycle.ts).

## Authentication model

Three independent auth surfaces. Don't confuse them:

- **Operator session** gates the operator UI and `/api/*` admin REST routes. Backed by a `user` row (argon2id `passwordHash` for `source='local'`, or an OIDC upsert for `source='idp'`). `POST /api/auth/login` sets a signed encrypted cookie, and subsequent requests carry it. The deployment ships seeded with one bootstrap user (`admin` / `admin`, `mustChangeCredentials=true`). First login is force-redirected to `/login/change-credentials`. Optional OIDC adds a "Sign in with IdP" button when `OAUTH_CLIENT_ID` + `OAUTH_CLIENT_SECRET` are set.
- **API keys** (Access grants) are the bearer credential for machine integrations, over `Authorization: Bearer <api_key>`. Where a key is valid is its `surfaces` set: `mcp` (the runtime channel at `/mcp/runtime/{channelRef}` plus the system mounts and the OpenAPI projection) or `rest` (upload staging `/api/uploads` + push data sources). The api_key is also the **scoping primitive**: a key narrows which collections and which capability bundles it reaches, enforced at the per-request MCP build, so the MCP wire and the OpenAPI projection inherit it (see [Access model](./access-model.md)). A grant backs exactly **one** channel (`service_channel.api_key_id` is unique): on a runtime endpoint the presented bearer must be that channel's own grant, and any other valid grant is rejected with the same `invalid_token` a garbage token gets. Grants are minted by the service publish, by the management MCP (`create_api_key`), or via `bun run cli`. There is no grant UI page. Plaintext is shown exactly once at creation. API keys are independent of operator sessions.
- **`/mcp/runtime/{channelRef}` authenticates per the channel's `credential_mode`**: `api_key` (the channel's own bearer: prefix-indexed lookup, argon2-verified, then scope-clamped), `enterprise_oauth` (a per-user JWT minted by Ladan's embedded authorization server), or `none` (an anonymous public channel, no bearer). The system mounts (`/mcp/management`, `/mcp/grounding`, `/mcp/openwebui-admin/{connectionId}`) accept any mcp-surface grant that carries the mount's explicit capability. Operator sessions are **never** valid on `/mcp/*`.

For the embedded authorization server and enterprise SSO, see [OAuth](./oauth.md). For the endpoint model, see [Runtime endpoints](./runtime-endpoint.md).

### Navigating grants (origin, group, tags)

Grants are hidden enforcement rows, not a navigation surface. The surviving operator surfaces are the **service page** (channel cards + the technical panel) and **`/services/matrix`**, the access matrix listing every live channel grant (including standalone ones) against the kunskapsytor it reaches.

The metadata survives as data on `api_key` rows:

- **Origin** records who minted a grant: `manual` (REST/MCP/CLI), `eneo`, `openwebui`, `service` (the grant a service channel owns). Every grant has one.
- **Group** is a single bucket a grant belongs to: the parent object, e.g. an Eneo assistant/space or an OpenWebUI/Eneo connection label. `null` ⇒ Ungrouped.
- **Tags** are freeform labels, stored as `resource_tag` rows (`resourceType='api_key'`).

The minting path sets origin (and group where a parent exists), and integrations set them at create time. `Source:` [`src/lib/auth/api-keys.ts`](../src/lib/auth/api-keys.ts), [`src/app/[locale]/(app)/services/matrix/page.tsx`](<../src/app/[locale]/(app)/services/matrix/page.tsx>).

### One grant, many knowledge bases, any plane

A grant is the whole "share a knowledge MCP" object. It spans multiple collections (the collection ceiling is a set), and when it is a published service channel the transport it points at is that channel's own derived endpoint at `/mcp/runtime/{channelRef}`: one URL, one tool surface, however many spaces the ceiling reaches. The same grant is consumed by many planes at once: Claude Code, opencode, a custom agent, or a paired chat platform. There is no separate "MCP" entity to create. Pick the knowledge bases in the service builder, choose what the service does, and hand out the result. See [Runtime endpoints](runtime-endpoint.md).

The service page shows the channel's runtime URL and its OpenAPI tool-server URL directly. The credential reveal (after a direct-MCP publish or a rotate) is the one place the bearer appears in cleartext: it shows the key once, next to the channel's MCP URL. Paste the URL and key into any MCP client's standard HTTP-server config (`Authorization: Bearer <key>`).

To put the same knowledge base into a chat platform instead, publish the service to an [Eneo](./eneo.md) space/assistant or an [OpenWebUI](./openwebui.md) model from the builder's Destination step. A direct-MCP channel for Claude Code and a channel provisioned to a chat platform reach the same collections through the same derivation.

`Source:` [`src/lib/runtime/urls.ts`](../src/lib/runtime/urls.ts), [`src/lib/services/overview.ts`](../src/lib/services/overview.ts).

## Operator roles (RBAC)

Operator accounts carry one of three roles, enforced with [CASL](https://casl.js.org). The role lives on `user.role` and defaults to `admin`, so existing accounts keep full access across an upgrade.

| Role     | Knowledge (Collections, Sources) | Observability (Health, Audit log) | Admin (Providers, Users) |
| -------- | -------------------------------- | --------------------------------- | ------------------------ |
| `admin`  | full                             | read                              | full                     |
| `editor` | full                             | read                              | none                     |
| `viewer` | read                             | read                              | none                     |

Enforcement is **authoritative from the database on every request**. The role is never trusted from a cookie:

- **Server components and actions** call `requireCan(action, subject)`. A denied check redirects home.
- **REST routes** call `requireCanApi(action, subject)`, returning `403` (wrong role) or `401` (missing/disabled user).
- **The operator UI** gates navigation and controls through a client `AbilityProvider`, so a viewer never sees the Providers or Users sections.

Both server gates re-check `user.disabledAt`, so disabling an account takes effect immediately. Assign roles on a user's detail page (`setUserRoleAction`, audited as `admin.user.set_role`). The form blocks editing your own role, blocks demoting the **last admin**, and is read-only for IdP-sourced users (whose role derives from IdP scopes).

Source: `src/lib/auth/rbac.ts` (role/ability matrix), `src/lib/auth/authz.ts` (gates).

## Launching to end users (launch kit)

End users never see Ladan — they meet it as "the assistant" inside their chat platform, and adoption hinges on someone telling them what that assistant knows. Ladan generates a **launch kit** per channel grant for exactly that: a plain-language one-pager ("Din assistent kan nu svara på frågor om X, Y och Z — prova att fråga …") for the intranet or launch email, plus a one-line banner text for the platform's announcement surface. Both are built from the grant's reachable knowledge spaces — the operator-authored audience descriptions and example questions on each collection plus live stats — in the organization's language, and stay vendor-neutral (they never name the host platform). The same per-space records back the always-on `what_i_can_help_with` tool, so what you announce and what the assistant says about itself can't drift.

Source: `src/lib/mcp/launch-kit.ts`, `src/lib/mcp/tools/describe-scope.ts`.

## Integrating with an upstream host

Ladan is single-tenant per deployment. A multi-tenant upstream host still shares one Ladan instance across its tenants: the host holds one operator-minted API key and proxies create/edit/delete calls on its users' behalf, enforcing tenant + space isolation on its own side via a small ownership map. Ladan stores no upstream-side identifiers.

**Endpoints an upstream host typically calls:**

- `POST /api/collections`: creates a bare Collection, returning `{ collection }`. No endpoint is minted. Grant access by minting an api_key with that collection in its ceiling (the management `create_api_key`, or `bun run cli`), or by publishing a service over it.
- `DELETE /api/collections/{slug}`: deletes the Collection. Channel grants whose ceiling named it keep working: the ceiling row cascades away, so the channel serves the remaining collections.
- `POST /api/api-keys/{id}/rotate` (admin REST): recovery path when the host loses a stored grant bearer. Returns a fresh plaintext. The old bearer is rejected on the next call.
