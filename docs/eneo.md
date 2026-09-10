# Add Ladan to Eneo (native MCP provisioning)

[Eneo](https://github.com/sundsvallai/eneo) (the Sundsvall/Intric municipal AI platform) registers external **MCP servers over Streamable HTTP** natively, which is the protocol Ladan serves at `/mcp/runtime/{channelRef}`. The [OpenWebUI integration](./openwebui.md) needs Ladan's OpenAPI projection plus a Python file-bridge. An Eneo integration registers a channel's runtime endpoint directly, with no projection and no bridge.

Ladan drives the setup by **publishing a service to an Eneo destination**. It registers the channel's runtime endpoint at Eneo's tenant root, installs the channel's own bearer as the stored credential (static-bearer channels only), and enables the registered server on a **surface**: a space and an assistant (writing a steering section into the assistant's system prompt), or every user's **personal chat** through Eneo's tenant-wide governance policy. One registration per channel: a grant backs exactly one channel, so a chat reaches exactly that service's knowledge.

This integration is a self-contained module (`src/lib/eneo/**`) with its own admin surface at **Ladan ▸ Integrations ▸ Eneo**. Eneo is one consumer of Ladan's standard MCP surface. There is no Eneo-specific code in Ladan's core MCP or auth paths.

## What a connection is

A connection is one `eneo_connection` row holding a label, the instance base URL (trailing slash trimmed), the parsed host (unique), and the Eneo admin API key encrypted with AES-256-GCM. Only the key's last 4 characters are stored in clear, as `serviceKeyPreview`.

- **One connection per deployment.** Ladan is single-tenant per deployment, so `createConnection` refuses a second row with `an Eneo connection already exists (one per deployment)`. The operator page offers **New connection** only from its empty state.
- **Validated before it is stored.** Create and update run one authenticated `GET /api/v1/spaces/` against the pair first. A refused or unreachable credential throws and nothing is written, so a persisted connection worked at least once.
- **Update re-validates only when it has to.** Changing the key or the base URL runs the probe again. A label-only edit skips it, so renaming works while the instance is down. An omitted or empty key keeps the stored one.
- **Delete is blocked while grants are bound.** `deleteEneoConnectionCommand` calls `assertConnectionHasNoBindings` first and fails with `CONNECTION_HAS_BINDINGS`, naming the owning services and any standalone grants. Unpublish those channels first. Once no binding remains, delete removes the row and the encrypted key. Deleting a connection makes no call to Eneo.
- **Audited.** `admin.eneo_connection.create`, `.update`, `.delete`, with the key masked in the audit params. All three commands require `manage` on `McpServer`.

`Source:` [`src/lib/eneo/connection.ts`](../src/lib/eneo/connection.ts), [`src/lib/commands/eneo.ts`](../src/lib/commands/eneo.ts), [`src/lib/services/ownership.ts`](../src/lib/services/ownership.ts).

## Eneo API key permission levels

Ladan calls Eneo's `/api/v1` admin API with the **single key stored on the connection** (`X-API-Key`). What that key may do is decided by three properties Eneo records on it, so set all three when you mint it in Eneo:

- **Scope** (`scope_type`): use `tenant`. A tenant-scoped key acts on every space in the tenant. (Eneo derives a per-space role from the scope too: `tenant` covers all spaces, `space` only its own space, `assistant`/`app` only the parent space.)
- **Permission** (`permission`): use `admin`. Every MCP-server catalog call is gated `@validate_permissions(ADMIN)`, and the per-space role is derived from the permission (`read` gives viewer, `write` gives editor, `admin` gives space-admin). `admin` is the only level that satisfies both the catalog calls and editing spaces and assistants.
- **Ownership**: make it **user-owned**, not a service key. Eneo (v2.0.0+, [PR #410](https://github.com/eneo-ai/eneo/pull/410)) rejects _service_ keys on every endpoint that **creates** a resource (`require_user_for_creation`): registering a new MCP server, creating a space, and creating an assistant. A service-owned key still reads, updates, syncs, approves, deletes, and re-points resources that already exist.

**A tenant-scoped, `admin`, user-owned key does everything Ladan needs.** A service-owned `admin` key works only when nothing new has to be created, which is re-provisioning over an MCP server, space, and assistant that all already exist. The first publication of any channel registers a new MCP server at Eneo's tenant root, and that registration is a create, so the first run needs the user-owned key.

Per Eneo call Ladan makes:

| Eneo call (method + path)                                       | Used by                                      | Permission | User-owned?      |
| --------------------------------------------------------------- | -------------------------------------------- | ---------- | ---------------- |
| `GET /spaces/`                                                  | connection probe, destination picker         | `read`+    | No               |
| `GET /spaces/{id}/`                                             | assistant picker, provisioning, teardown     | `read`+    | No               |
| `POST /spaces/`                                                 | provisioning, create-space mode only         | space role | **Yes** (create) |
| `PATCH /spaces/{id}/`                                           | provisioning, teardown                       | `write`+   | No               |
| `GET /mcp-servers/`                                             | provisioning (index by id and URL)           | `admin`    | No               |
| `POST /mcp-servers/` (register with declared tool catalog)      | first provisioning of a channel              | `admin`    | **Yes** (create) |
| `POST /mcp-servers/{id}/` (update in place)                     | re-provisioning a reused row                 | `admin`    | No               |
| `POST /mcp-servers/settings/{id}/` (push the tenant credential) | provisioning, static-bearer channels only    | `admin`    | No               |
| `POST /mcp-servers/{id}/tools/sync/`                            | re-provisioning, static-bearer channels only | `admin`    | No               |
| `POST /mcp-servers/{id}/tools/review/approve-all/`              | re-provisioning, static-bearer channels only | `admin`    | No               |
| `GET /mcp-servers/{id}/tools/`                                  | provisioning (tool ids to enable)            | `admin`    | No               |
| `DELETE /mcp-servers/{id}/`                                     | teardown, and cleanup after a failed create  | `admin`    | No               |
| `POST /spaces/{id}/applications/assistants/`                    | provisioning, create-assistant mode only     | `write`+   | **Yes** (create) |
| `GET /assistants/{id}/`                                         | provisioning, teardown                       | `read`+    | No               |
| `POST /assistants/{id}/` (MCP wiring + system prompt)           | provisioning, teardown                       | `write`+   | No               |
| `GET /admin/governance-policy/`                                 | personal-chat provisioning, probe, status    | `admin`    | No               |
| `PUT /admin/governance-policy/` (`mcp_restriction` only)        | personal-chat provisioning, teardown         | `admin`    | No               |

The `read`/`write`/`admin` levels are the per-space role the tenant-scoped key resolves to, so a `tenant` + `admin` key satisfies the highest cell in the table. Requirements were ground-truthed against Eneo's backend (`mcp_servers/.../mcp_server_router.py` and `mcp_server_service.py` for `@validate_permissions(ADMIN)`, `spaces/api/space_router.py` and `assistants/api/assistant_router.py`, `authentication/auth_dependencies.py` for `require_user_for_creation`, and `actors/.../space_actor.py` for `_get_api_key_role`).

`Source:` [`src/lib/eneo/client.ts`](../src/lib/eneo/client.ts), [`src/lib/eneo/server-registration.ts`](../src/lib/eneo/server-registration.ts), [`src/lib/eneo/provision-grant.ts`](../src/lib/eneo/provision-grant.ts).

## Credential validation

A stored connection is only useful while Eneo still accepts its key. A revoked or expired key stays invisible until something fails on it. Ladan checks in three places through one probe: a single authenticated `GET /spaces/` against the connection.

**On save.** `create_eneo_connection` and `update_eneo_connection` run the probe before writing the row. A refused or unreachable credential fails the call and stores nothing. An update re-validates only when the key or the base URL changes.

**On the integration page.** Each connection card probes on render and shows one of four states under the header: the key works (with the number of spaces it sees), Eneo refused the key, nothing answered at the base URL, or the instance returned something unreadable. Each failing state names the fix instead of the HTTP status.

**In the service builder.** The destination step loads its space picker through the same path. A refused key renders in place as a classified alert with a retry and a link back to Integrations ▸ Eneo, instead of a toast carrying Eneo's raw response body.

Classification stays vendor-neutral. The thin HTTP clients throw `IntegrationAuthError` on 401 and 403, and `IntegrationUnreachableError` on a socket-level failure. Every surface branches on those two types instead of re-reading status codes. Operator UI renders translated copy per reason (`Integrations.health.*`). The management MCP tools return the stable English `reason` and `detail`.

Probe a stored connection at any time with the `probe_eneo_connection` management tool.

`Source:` [`src/lib/integrations/connection-probe.ts`](../src/lib/integrations/connection-probe.ts), [`src/lib/eneo/connection.ts`](../src/lib/eneo/connection.ts), [`src/lib/commands/eneo.ts`](../src/lib/commands/eneo.ts), [`src/lib/net/integration-fetch.ts`](../src/lib/net/integration-fetch.ts).

## Prerequisites

1. **A Ladan service scoped to some knowledge.** Build a service (Ladan ▸ Tjänster) over the kunskapsytor you want the Eneo assistant to search. Publishing it with an Eneo destination mints the channel and its grant for you, so there is no separate grant step. On an `api_key` channel Eneo authenticates with the channel's static bearer.
2. **An Eneo API key.** In Eneo, create a **user-owned admin key** (`X-API-Key`, `permission=ADMIN`, `scope_type=tenant`, owned by a user rather than a service). Ladan uses it to call Eneo's `/api/v1` admin API on your behalf. See [Eneo API key permission levels](#eneo-api-key-permission-levels) for why each property is needed. In short, registering an MCP server is a create, which Eneo refuses for service-owned keys.

   > Eneo blocks API-key creation over its API (`POST /api/v1/api-keys` requires an interactive session), so Ladan cannot self-provision this key. Create it in Eneo's UI and paste it into Ladan. See [Eneo-side limitations](#eneo-side).

3. **Reachability.** Eneo's backend must reach Ladan's `PUBLIC_BASE_URL` to load and call the exposed tools.

## Setup

1. **Add the connection.** Ladan ▸ Integrations ▸ Eneo ▸ **New connection** (the button appears only while no connection exists, because a deployment holds one). Enter a label, Eneo's base URL, and the admin key. Ladan validates the pair against the live instance before storing it (see [Credential validation](#credential-validation)), so a key Eneo refuses never reaches the database.
2. **Publish a service with an Eneo destination** (see [Publish a service to an Eneo space](#publish-a-service-to-an-eneo-space)). Once published, the channel appears under **Provisioned grants** on the connection card with its owning service, space, assistant, backing grant, and a Synced/Out-of-sync badge. Each row carries a sync button, and selecting rows exposes a **Sync selected** bulk action.
3. Ask the assistant a question that needs the knowledge. Eneo calls Ladan's `search_knowledge` (and any other exposed tool) and grounds its answer.

## Publish a service to an Eneo space

Publishing wires one Ladan service into one Eneo space and, optionally, one assistant in it. The channel's grant becomes the bearer for that target and binds 1:1, so it cannot also back another target.

Do it from the service builder's **Destination** step, or from the day-two publish dialog on the service page. Pick the **Eneo** destination, then:

- **Space**: an existing space, or a new one by name.
- **Assistant**: an existing assistant in that space, a new one by name, or none. Space-level-only publication is an explicit Advanced option, because it leaves no end-user chat surface to test.

### What Ladan does, in order

Guards run first. The grant must exist and not be revoked, any recorded binding must point at this same connection and space, the grant must be a service channel (a standalone grant has no runtime URL), and no other binding on this connection may already list the channel's runtime URL.

1. **Rotate the grant** to obtain a fresh bearer. Ladan never stores grant cleartext, so rotation is the only way to get a usable token. Skipped for an [SSO channel](#per-user-sso-provisioning-enterprise_oauth-channels), which installs no credential.
2. **Stamp the grant's grouping**: `origin` becomes `eneo` and `groupLabel` becomes the connection's label. This overwrites the `origin: service` and service-name group that publishing set a moment earlier, so an Eneo-provisioned channel grant lists under the connection on `/api-keys`.
3. **Create the space** with `POST /api/v1/spaces/`, in create-space mode only.
4. **Index Eneo's MCP catalog** with `GET /api/v1/mcp-servers/`, keyed by id and by normalized URL.
5. **Compute the declared tool catalog** from the channel's real authenticated `tools/list`, run in-process through the same server build the wire uses (`src/lib/mcp/wire-tool-catalog.ts`), so the declared names match the wire exactly. Eneo's runtime exposes the intersection of the declared catalog and the live list. Registration is refused outright when the catalog is empty.
6. **Register the server.** No row at that URL yet means one `POST /api/v1/mcp-servers/` carrying the declared catalog, followed by `POST /api/v1/mcp-servers/settings/{id}/` to store the bearer. There is no post-create sync or approval round-trip. A row already at that URL is reused instead: `POST /api/v1/mcp-servers/{id}/` pushes the full desired state, `POST /api/v1/mcp-servers/settings/{id}/` refreshes the bearer, then `POST /api/v1/mcp-servers/{id}/tools/sync/` and `POST /api/v1/mcp-servers/{id}/tools/review/approve-all/` converge the tools against the live endpoint. Sync works headlessly here because Eneo authenticates it with the stored bearer. The registered name is `Ladan · {service name}` and the description is the grant's name plus `(registered by Ladan)`.
7. **Read the tool ids** with `GET /api/v1/mcp-servers/{id}/tools/`.
8. **Enable on the space**: `GET /api/v1/spaces/{id}/`, then `PATCH /api/v1/spaces/{id}/` with `mcp_servers` set to the space's existing list unioned with ours.
9. **Enable on the assistant**, when one is targeted. Create it first with `POST /api/v1/spaces/{id}/applications/assistants/` in create mode. Then `GET /api/v1/assistants/{id}/` and one `POST /api/v1/assistants/{id}/` carrying three things: `mcp_servers` unioned, `mcp_tools` merged with every one of our tool ids enabled, and the assistant's system `prompt`. Eneo's prompt update replaces the whole text, so Ladan reads the current text and splices its own fenced section in. Operator-authored prompt text around the fence survives. This is the same marker-upsert flow OpenWebUI provisioning uses.
10. **Record the binding** (`grant_target_binding`): the space as `targetRef`, the channel's runtime URL, the Eneo server id and tool ids, the space and assistant names for display, the `spaceCreated`/`assistantCreated` flags (preserved across later syncs so teardown still knows what Ladan created), and the drift fingerprint plus its snapshot.

Ladan **creates** the MCP server registration, and a space or assistant only when you chose create mode. Ladan **reuses** an existing space, an existing assistant, and an existing MCP-server row that already sits at the same URL. Ladan **never** creates Eneo users, API keys, collections, or websites, and never edits anything in Eneo outside those objects.

Eneo keys MCP servers by URL, and a runtime URL belongs to exactly one channel, so a collision fires only on a double-publish race for the same channel. Ladan rejects it rather than silently replacing the installed key.

> **Provisioning needs a user-owned Eneo key.** Even attaching to an existing space and assistant registers the channel's runtime endpoint at the tenant root first, and that registration is a create. Creating a new space or assistant needs it too. A service-owned key suffices only for re-provisioning, where every object already exists.
>
> **Today's flow is admin-rooted.** Every MCP server must be registered at the tenant root before it can be enabled on a space. Eneo's roadmap is to let MCP servers be added directly to a space. When that lands only `server-registration.ts` changes, and the rest of the choreography is unaffected.

## Publish a service to Eneo's personal chat

Eneo's personal chat is the default assistant in every user's personal space. It is not a space Ladan can enable a server on: Eneo exposes MCP servers there only through the tenant-wide **personal-assistant governance policy** (Eneo 2.2, [PR #417](https://github.com/eneo-ai/eneo/pull/417)), whose `mcp_restriction` dimension holds an allowlist of registered servers. When the tenant's switch **Tillåt verktyg i personlig assistent** (Allow tools in the personal assistant) is on, every user's personal chat gets exactly that allowlist; each user can still switch a listed server off per conversation in the composer, and the admin's `is_default_enabled` seeds that toggle.

Pick the **Eneo** destination, then **Personlig assistent (alla användare)** as the surface. The step reads the connected Eneo's policy and says up front whether the switch is on, and whether the instance has the policy at all. **På som standard** decides the seed for each user's toggle.

### What Ladan does, in order

1. **Register the server** exactly as for a space: rotate the grant (bearer channels), register the channel's runtime endpoint at the tenant root with its declared catalog, install the credential. One registration serves every surface the channel is enabled on.
2. **Read the policy** with `GET /api/v1/admin/governance-policy/`. A 404 means the Eneo predates the policy; the publish fails with `this Eneo has no personal-assistant governance policy (needs Eneo 2.2, PR #417)` and the channel stays retryable.
3. **When the switch is off, write nothing.** Eneo clears the allowlist whenever `mcp_restriction.enabled` is false, so there is nothing to add to. Ladan never flips the switch either: doing so would also drop web search and image generation for every user, because those are governed by the same dimension and start unselected. The surface is recorded **unwired** and the channel reads [`surface_disabled`](#upstream-status-reading-the-destination-back) with a link to Eneo's **Personlig assistent ▸ Konfiguration** page. Once an Eneo admin turns the switch on, **Sync** in Ladan adds the server (or the admin picks Ladan's server there; the next probe reads it as wired either way).
4. **When the switch is on, union the server in.** The PUT replaces the whole `mcp_restriction` dimension and resets `capabilities` when omitted, so Ladan echoes the current servers, tool denials, and capabilities verbatim and adds (or replaces) its own `{ mcp_server_id, is_default_enabled }` entry. Nothing else in the policy is touched: models, prompt enforcement, reasoning, and skills are never sent.
5. **Record the binding** with `targetRef = personal_default_assistant` (Eneo's policy scope) and `targetMeta.personalChat.enabledByDefault`, and a `personal_chat` reach row under the channel.

The same channel can be enabled on a space **and** the personal chat: publishing the service to the other surface on the same connection is the enable-extension path, and the reach tree lists both. Unpublish tears down every surface.

### Reach and identity

The personal chat reaches every user in the tenant with personal chat, and Ladan can neither see nor control who they are. With a static-bearer channel every one of them calls Ladan as the same key. Tick **Per användare via organisationens IdP (SSO)** in the destination step to publish an [SSO channel](#per-user-sso-provisioning-enterprise_oauth-channels) instead: Eneo's broker exchanges each user's IdP session for a Ladan-minted token, and the channel's ABAC bindings narrow the ceiling per person. The toggle appears only when the deployment trusts an issuer (`IDJAG_TRUSTED_ISSUER` or `OAUTH_ISSUER`).

### Steering in the personal chat

Nothing is written into any Eneo prompt for this surface. Eneo drops the `instructions` a server returns at `initialize` and never shows a server's description to the model; only **tool descriptions** reach it, and they disappear the moment a user switches the server off. A static block in the policy's enforced prompt would apply to every user regardless of that toggle, so Ladan does not write one. Instead:

- Ladan's retrieval tools carry a scope sentence in their descriptions (the collections in scope, and "use it instead of prior knowledge for questions about them"), which follows the toggle by construction and works against a released Eneo.
- A companion Eneo change appends each **active** server's `instructions` to the system prompt after the per-turn toggle narrowing. Ladan already returns the per-grant steering there, so it lights up with no Ladan change. Until it ships, the compatibility card lists this as **Steering in the personal assistant**.

### Teardown

Unpublishing removes Ladan's entry from the allowlist and any deny-set entries for its tools, echoing everything else, then deletes the registration and rotates the grant as usual. The switch is left as it was, with one exception Eneo forces: it refuses to store an enabled policy that allows nothing, so when Ladan's server was the only allowed server and no capability was selected, the dimension is switched off, which is the "nothing allowed" state Eneo can represent.

`Source:` [`src/lib/eneo/provision-grant.ts`](../src/lib/eneo/provision-grant.ts), [`src/lib/eneo/client.ts`](../src/lib/eneo/client.ts), [`src/lib/schemas/provisioning.ts`](../src/lib/schemas/provisioning.ts), [`src/lib/commands/eneo.ts`](../src/lib/commands/eneo.ts).

### Driving it from an agent

The Eneo publication is a **service** operation, so drive it with `publish_service_channel`, `sync_service_channel`, and `unpublish_service_channel`, plus `list_eneo_connections`, `probe_eneo_connection`, `create_eneo_connection`, `list_provisionable_spaces`, `list_provisionable_assistants`, and `get_eneo_personal_chat_status` for discovery and setup. The Eneo target carries a `surface`: `{ kind: "space", space, assistant? }` or `{ kind: "personal_chat", enabledByDefault }`. The generic `provision_grant_to_target`, `sync_grant_provisioning`, and `unprovision_grant_from_target` ops reject a grant that a service owns (`GRANT_SERVICE_OWNED`), and every Eneo-provisionable grant is a service channel, so those three are not the Eneo path. See [Management MCP server](management-mcp.md).

`Source:` [`src/lib/eneo/provision-grant.ts`](../src/lib/eneo/provision-grant.ts), [`src/lib/eneo/server-registration.ts`](../src/lib/eneo/server-registration.ts), [`src/lib/commands/services.ts`](../src/lib/commands/services.ts), [`src/lib/commands/provisioning.ts`](../src/lib/commands/provisioning.ts).

### Per-user SSO provisioning (enterprise_oauth channels)

A channel in `enterprise_oauth` mode rejects static bearers. Callers present per-user JWTs minted by Ladan's [embedded authorization server](./oauth.md). Eneo consumes such a channel through its **SSO (via organisationens IdP)** auth type. Its token broker runs the two-leg ID-JAG exchange per signed-in user (IdP session, signed assertion, Ladan-minted access token), so each Eneo user reaches Ladan as their verified self instead of through one shared key.

The two registration payloads differ like this:

|                              | `api_key` channel                                   | `enterprise_oauth` channel                                     |
| ---------------------------- | --------------------------------------------------- | -------------------------------------------------------------- |
| `http_auth_type`             | `bearer`                                            | `bearer`                                                       |
| `auth_scope`                 | `static_bearer`                                     | `per_user`                                                     |
| `exchange_protocol`          | not sent                                            | `id_jag`                                                       |
| `http_auth_config_schema`    | `{ token }` (the rotated grant cleartext)           | omitted                                                        |
| `expected_idp_issuer`        | `null`                                              | `IDJAG_TRUSTED_ISSUER`, falling back to `OAUTH_ISSUER`         |
| `target_resource_or_scope`   | `null`                                              | `OAUTH_AUDIENCE` when set, otherwise the channel's runtime URL |
| Credential stored in Eneo    | yes, via `POST /mcp-servers/settings/{id}/`         | no, nothing is stored                                          |
| Grant rotated on provision   | yes, every run                                      | no, the cleartext is left alone                                |
| Tool catalog on re-provision | re-synced and re-approved against the live endpoint | frozen at the create-time catalog                              |

The resource identifier Ladan declares matches the audience the runtime verifier checks inbound tokens against (`audienceForChannel`), so a token minted for one channel cannot be replayed at another. The channel's own grant supplies the collection ceiling and the ABAC bindings each verified user is narrowed against. There is no separate backing-grant record and no `mcp_server.grant_id` seat.

A channel carries exactly one `credential_mode`, so a registration is either static bearer or SSO, never both. To serve both audiences, publish two channels.

Prerequisites, all on the identity side:

- The shared IdP must mint ID-JAG assertions for Eneo (an Okta Cross App Access-style federation client), and Ladan must trust that issuer (`IDJAG_TRUSTED_ISSUER`, optionally `IDJAG_ALLOWED_CLIENT_IDS`). Provisioning fails up front when neither `IDJAG_TRUSTED_ISSUER` nor `OAUTH_ISSUER` is set.
- Eneo users must sign in through that IdP. The broker exchanges their session's ID token.
- The Eneo deployment must run with `MCP_OAUTH_ENABLED=true`, or the SSO create call returns 501.

Registration is a single `POST /mcp-servers/` carrying the declared catalog, so no admin-time probe or tool sync ever runs against an SSO channel. Those authenticate with a stored credential, which SSO servers do not have. At runtime Eneo exposes the intersection of the declared catalog and each signed-in user's live authenticated `tools/list`, so per-user ABAC narrowing still applies.

One limit follows from that. Eneo's update endpoint accepts no catalog, so a changed tool surface on an already-registered SSO server does not propagate on re-provision. Unpublish and publish again to re-declare it. `perUserSso` is set on the publish destination target, from the destination step's SSO checkbox (shown when the deployment trusts an issuer) or from `publish_service_channel`.

`Source:` [`src/lib/eneo/provision-grant.ts`](../src/lib/eneo/provision-grant.ts), [`src/lib/eneo/server-registration.ts`](../src/lib/eneo/server-registration.ts), [`src/lib/runtime/resolve.ts`](../src/lib/runtime/resolve.ts), [`src/lib/schemas/provisioning.ts`](../src/lib/schemas/provisioning.ts).

## Drift and re-sync

Provisioning is a one-time push. Editing the service afterwards does not re-push, so the Eneo side silently goes stale. Every provision records a **fingerprint** of the grant-derived inputs it pushed, plus the structured snapshot behind it.

The fingerprint covers exactly five things:

- the channel's ref, runtime URL, service name, and credential mode,
- the collection slugs the grant's ceiling reaches (sorted, or null for an unrestricted ceiling),
- the grant's effective tool kinds (sorted),
- the generated steering section, built from the grant-derived half of the Eneo host descriptor (the registered server name and its tool prefix),
- nothing else. Starter chips fingerprint for OpenWebUI only.

The fingerprint is a pure function of the grant. It never reads Eneo. **Out of sync** therefore means "the grant now differs from what was last pushed", not "Eneo's state differs from Ladan's". A binding recorded before fingerprinting existed (null fingerprint) also reads as stale, which nudges one push of the current state. Changes made on the Eneo side (someone deleted the registered server, detached it from the space, or attached a new collection to the assistant) do **not** show up as drift.

A re-sync re-runs the same provisioner against the recorded space and, when one was bound, the recorded assistant. It:

- rotates the bearer again and re-pushes it (static-bearer channels),
- updates the Eneo server row in place (name, URL, description, auth fields),
- re-syncs and re-approves the tool list against the live endpoint (static-bearer channels only),
- unions the server onto the space and the server plus tools onto the assistant,
- rewrites Ladan's fenced section of the assistant's system prompt,
- re-records the fingerprint and snapshot, preserving the `spaceCreated`/`assistantCreated` flags.

A re-sync does **not**: create a new space or assistant, remove Ladan's server from any space or assistant it was previously enabled on, prune `mcp_tools` entries for tools that no longer exist (the merge is union-only, so a stale `tool_id` stays in the assistant's list until teardown), or re-declare the tool catalog on an SSO server.

The service page shows the stale state as `channelOutOfSync` and offers a one-click **Sync**. The Eneo integration page shows the same per row. `get_provision_drift` returns `{ provisioned, stale }` over the management MCP, and `sync_service_channel` performs the push for a service channel.

`Source:` [`src/lib/grants/provision-fingerprint.ts`](../src/lib/grants/provision-fingerprint.ts), [`src/lib/commands/provisioning.ts`](../src/lib/commands/provisioning.ts), [`src/lib/eneo/provision-grant.ts`](../src/lib/eneo/provision-grant.ts).

## One channel per connection: registration and enablements

Eneo's real model is register-once, enable-many: an MCP server is registered GLOBALLY at the tenant root, and spaces and assistants merely enable or disable it. Ladan mirrors that model exactly. A service holds **one managed channel per Eneo connection** — one grant, one runtime URL, one registration named `Ladan · {service}` — and every surface it is enabled on is an **enablement row** (`channel_enablement`) under that channel: kind (`space` / `assistant` / `personal_chat` / `server_duplicate`), the vendor ref and display name, whether Ladan created the object, its wiring state, and the per-space access acknowledgment. The personal chat is one row per channel, with the policy scope `personal_default_assistant` as its ref.

Publishing the service to the same connection a second time therefore never mints a sibling grant or a look-alike registration (`Ladan · X (2)`): the publish command detects the existing channel's binding on that connection and routes to an **enable extension** — the provisioner reuses the registration by URL, unions it onto the new space/assistant, and records the new enablement rows. Enabling a NEW space re-asks the access acknowledgment (who reaches the service is governed by that space's membership); adding an assistant inside an already-acknowledged space does not. The extension is audited as `admin.service.enable_channel_surface`, and unpublish tears down the FULL reach list — every enabled surface, adopted side-attachments included.

The service page renders reach with progressive disclosure: one space + one assistant keeps the compact typed path (`space › assistant` with role eyebrows); more surfaces, a detach, or a discovered attachment expands the row into a reach tree ("Aktiverad på") with a per-surface wiring badge.

Deployments carrying pre-enablement duplicates (two channels of one service into the same connection) converge by unpublishing the surplus channel and re-publishing its surface — the reuse path lands it as an enablement on the remaining channel.

`Source:` [`src/lib/services/channel-enablements.ts`](../src/lib/services/channel-enablements.ts), [`src/lib/eneo/provision-grant.ts`](../src/lib/eneo/provision-grant.ts), [`src/lib/commands/services.ts`](../src/lib/commands/services.ts).

## Upstream status: reading the destination back

Drift never reads Eneo, so the channel row carries a second axis: a cached read of the destination that answers "is what we pushed still there". The probe walks the whole delivery path — every enablement row — because each break fails differently: each enabled space exists (`target_missing`), Ladan's server is still registered at the tenant root (`tools_detached`), each space's wiring still carries it (`tools_detached`, detail names the space), each enabled assistant still exists (`surface_missing`), and each assistant's wiring still carries it (`tools_detached`, detail names the assistant). The wiring checks matter because Eneo's per-space and per-assistant toggles detach a server without deleting anything — existence checks alone read green while no user can reach the tools. Every row's own `wired` flag is kept current, so the reach tree shows WHERE the path broke. A `personal_chat` row is read from the governance policy: the switch on and Ladan's server allowlisted reads wired; the switch on but the server gone reads `tools_detached` (re-sync fixes it); the switch off reads **`surface_disabled`**, which is not a fault (re-sync cannot fix it; the remedy is the linked Eneo page, after which a re-sync or the admin's own pick completes the wiring); an Eneo without the policy reads `surface_missing`. `unauthorized` and `unreachable` classify connection problems without claiming anything about the provisioning. Results are cached on the binding for five minutes with a six-second probe deadline, so a slow Eneo degrades to "checked N minutes ago" instead of hanging the service page. The row offers the same two remedies as drift: re-sync (the removal was a mistake) or unpublish (it was deliberate) — and a successful re-sync refreshes the cached verdict immediately, so the remedy clears the warning it fixed.

**Extra attachments — the inverse question.** An Eneo admin can also enable Ladan's registered server on spaces Ladan never put it on, or copy the channel's runtime URL into a brand-new server entry. Nothing Ladan recorded changes, so only a read finds it. The operator's explicit **Check now** (never a page render) runs a sweep after a healthy probe:

- **Duplicate entries**: any server whose `http_url` equals one of the channel's own registered URLs but whose id is not Ladan's — the copy-paste case id-matching cannot see.
- **Foreign spaces**: `GET /spaces/` (sparse, so each foreign space costs a `GET /spaces/{id}/`), flagging spaces whose `mcp_servers` include Ladan's id or a duplicate's. Capped at 25 spaces per sweep; past the cap the result says so.
- **The personal chat**: one `GET /admin/governance-policy/`, flagging an allowlist entry for Ladan's id or a duplicate's while the switch is on, when Ladan never enabled the personal chat itself (an Eneo admin added it by hand).

Findings land as `origin: discovered` enablement rows — the same reach list the operator already reads — and raise the `extra_attachments` state: a decision, not a fault, since nothing is broken and re-sync fixes nothing. The security boundary is the channel's grant, so extra attachments widen _who can call_, never _what is reachable_; per-user SSO channels are immune by construction, since every caller's own identity bounds access. The operator either **approves the reach** (`acknowledge_service_channel_reach`, audited — the row becomes `adopted`, joins the recorded reach, and survives later sweeps) or removes the attachment in Eneo; Ladan never mutates a space it does not own. Stale discoveries drop off the list once the attachment is gone upstream; an adopted row that disappears keeps its approval but reads unwired.

Two honesty limits: the sweep sees only spaces the connection's key can list, so a clean result means "nothing found where we looked" (the row states how many spaces were swept, and whether the cap truncated the sweep); and assistants inside recorded spaces are expected reach, so they are never flagged.

`Source:` [`src/lib/integrations/upstream-status.ts`](../src/lib/integrations/upstream-status.ts), [`src/lib/services/channel-upstream.ts`](../src/lib/services/channel-upstream.ts), [`src/lib/eneo/service-adapter.ts`](../src/lib/eneo/service-adapter.ts), [`src/lib/eneo/extra-attachments.ts`](../src/lib/eneo/extra-attachments.ts).

## Unpublish and teardown

Teardown runs the same Eneo-side steps whichever entry point you use. Each step is best-effort: a failure is swallowed so partially-removed remote state still lets Ladan clear its own row.

1. **Detach from the assistant**, when one was bound. `GET /assistants/{id}/`, then `POST /assistants/{id}/` with our server ids filtered out of `mcp_servers`, our tool ids filtered out of `mcp_tools`, and Ladan's fenced section stripped from the system prompt. The prompt is re-sent only when the strip actually changed it, so teardown never mints a redundant prompt version on an assistant Ladan never steered.
2. **Detach from the space.** `GET /spaces/{id}/`, then `PATCH /spaces/{id}/` with our server ids filtered out.
3. **Delete the registration.** `DELETE /mcp-servers/{id}/` for each recorded id, tolerating a 404.
4. **Rotate the grant**, which invalidates the bearer that was installed in Eneo. This runs for SSO channels too, even though nothing was installed there.
5. **Drop the binding row.**

What the two entry points then do differs:

- **Unpublish the service channel** (the service page, or `unpublish_service_channel`): after teardown, Ladan **revokes** the grant and detaches the channel from the service. The channel is gone. A teardown failure keeps the channel with the error recorded, so the operation stays retryable.
- **`unprovision_grant_from_target`**: teardown only. The grant stays active and keeps its scope, so the same grant is re-provisionable. This path rejects service-owned grants, so it does not apply to a published Eneo service channel today.

**Left behind in Eneo:** spaces and assistants Ladan created are never deleted, because they hold operator customizations and chat history. Any operator prompt text outside Ladan's fence survives. Everything else in the space is untouched.

`Source:` [`src/lib/eneo/provision-grant.ts`](../src/lib/eneo/provision-grant.ts), [`src/lib/commands/services.ts`](../src/lib/commands/services.ts).

## Failure modes

These are the errors the code actually produces. A failed publish or sync lands on the channel row as `lastOperationError` and stays retryable.

| Message                                                                                                               | When                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `an Eneo connection already exists (one per deployment)`                                                              | Creating a second connection.                                                                                                                    |
| `Eneo at {baseUrl} did not accept the credential ({reason}): {detail}`                                                | Create or update with a key Eneo refuses (`unauthorized`), an address nothing answers at (`unreachable`), or an unusable response (`error`).     |
| `this connection still has N provisioned grant binding(s) ...`                                                        | Deleting a connection while grants are bound. Lists the owning services and standalone grants.                                                   |
| `this grant is not a service channel, so it has no runtime endpoint to expose; publish it from its service`           | Provisioning a standalone grant.                                                                                                                 |
| `cannot provision a revoked grant`                                                                                    | The grant was revoked.                                                                                                                           |
| `this grant is already provisioned to a different target; create a new grant for this space`                          | The grant's recorded binding points elsewhere, or create-space mode ran on an already-bound grant.                                               |
| `this channel's endpoint is already exposed on this Eneo ({url}); the other publication holds the installed key`      | Another binding on this connection already lists the channel's runtime URL.                                                                      |
| `an SSO channel needs IDJAG_TRUSTED_ISSUER (or OAUTH_ISSUER) configured so Eneo knows which IdP sessions to exchange` | Publishing an `enterprise_oauth` channel without a trusted issuer.                                                                               |
| `refusing to register "{name}" in Eneo: {url} exposes no tools for this grant ...`                                    | The computed wire catalog is empty. Widen the grant's collections or capabilities.                                                               |
| `Eneo could not connect to "{name}": {error}`                                                                         | Eneo created the row but its create-time probe failed. Ladan deletes the row it just created, so the failed run leaves nothing behind.           |
| `Eneo registered "{name}" but discovered no tools ...`                                                                | A static-bearer re-provision synced zero tools. Check reachability from Eneo and the bearer's scope.                                             |
| `Eneo API {status} for {path}: {body}`                                                                                | Any other non-2xx from Eneo. 401 and 403 surface as `IntegrationAuthError` instead, and a socket-level failure as `IntegrationUnreachableError`. |
| `this grant is a channel of service "{name}" ...`                                                                     | Calling `provision_grant_to_target`, `sync_grant_provisioning`, or `unprovision_grant_from_target` on a service channel. Use the service ops.    |

`Source:` [`src/lib/eneo/provision-grant.ts`](../src/lib/eneo/provision-grant.ts), [`src/lib/eneo/server-registration.ts`](../src/lib/eneo/server-registration.ts), [`src/lib/eneo/client.ts`](../src/lib/eneo/client.ts), [`src/lib/services/ownership.ts`](../src/lib/services/ownership.ts).

## Steering the assistant

A capable model left to itself answers org-specific questions from its training data and never calls a tool, which is exactly wrong for a grounded assistant. To fix that, the assistant needs one instruction: **use the tools, do not answer from memory.** Ladan delivers it three ways, and the three texts are not identical.

- **Automatic, on provisioning.** Publishing a service to an Eneo space **with an assistant targeted** writes the steering section straight into that assistant's system prompt, inside a Ladan fence so any operator prompt around it stays intact. This variant is tailored to Eneo (see [Coexisting with Eneo's own knowledge](#coexisting-with-eneos-own-knowledge)). A space-level-only publication writes nothing, because there is no assistant to write into.
- **Automatic, over MCP `instructions`.** Every Ladan server returns a per-grant steering prompt in the MCP `initialize` response, built from exactly the tools the grant exposes and the connect-time exposure mode. This variant carries no host descriptor and no organization name. A host that folds `instructions` into its system prompt picks it up with no extra step. Whether Eneo surfaces `instructions` to its model is an Eneo-side behavior. Confirm it on your instance.
- **Copy-paste.** The `get_grant_steering_prompt` management op returns the **host-agnostic** variant for a grant plus exposure mode, which is the one that opens with an identity sentence and uses the deployment's organization name. It is not the text provisioning writes into an Eneo assistant. It requires `manage` on `Evaluation` and at least one registered completion model. Use it for hosts you wire by hand.

The prompt is English (an LLM instruction, like tool descriptions). It tells the model to answer in the user's language, so Swedish end-users still get Swedish answers.

`Source:` [`src/lib/mcp/steering-prompt.ts`](../src/lib/mcp/steering-prompt.ts), [`src/lib/mcp/server.ts`](../src/lib/mcp/server.ts), [`src/lib/commands/evaluations.ts`](../src/lib/commands/evaluations.ts), [`docs/consuming-servers.md`](./consuming-servers.md).

### Coexisting with Eneo's own knowledge

Eneo retrieves from its own attached knowledge. An assistant with collections, websites, or integration knowledge attached in `knowledge_mode: tool` gets a loopback MCP server exposing `search_knowledge`, `describe_source`, `read_source`, and `list_knowledge_sources`, plus a system-prompt block declaring that those built-in tools take precedence over every other server's, including servers whose tools carry similar names. Ladan ships a `search_knowledge` of its own, so a prompt written for a host with no knowledge would compete for the same questions.

The version Ladan **writes into an assistant** is therefore built differently from the copy-paste one. It:

- **never claims the assistant's identity.** There is no `You are an assistant for …` sentence. Ladan's section is appended after the operator's own prompt, so an identity line there would win on recency and replace the persona the operator wrote.
- **puts Eneo's retrieval first.** Ladan's tools are declared an additional source: reach for them when the question falls outside the assistant's own sources, when Eneo's search returned nothing or answered only part, or when the task needs something only Ladan has. When the assistant already holds knowledge, the block names Eneo's tools and sources outright.
- **names the tool prefix.** Eneo proxies a remote server's tools as `{sanitized_server_name}__{tool}`, so the block states the prefix once and tells the model to match on the suffix and never confuse a Ladan tool with a same-named built-in one. Ladan predicts the prefix exactly, because it chose the registered name.
- **stops claiming every attachment.** Files go through Ladan's ingest tools when the file is tabular, is audio, was too large to be inlined, or when you want Ladan's citations. Otherwise the model answers from the text Eneo already inlined.
- **does not dead-end.** An empty Ladan result sends the model on to the other tools that could cover the question, matching Eneo's own fallback rule, instead of reporting failure immediately.

The copy-paste prompt and the MCP `instructions` field are unchanged by this. They target hosts Ladan knows nothing about.

**Re-sync after changing the assistant's knowledge.** The block is generated from what the assistant held at provision time and does not refresh itself. The precedence rule ships unconditionally, so attaching an Eneo collection later still leaves the model correctly steered, but the concrete "your own sources are X, searchable with Y" paragraph appears only after a re-sync. Drift detection does not flag this, because the fingerprint covers the grant's own shape and not Eneo's state.

`Source:` [`src/lib/eneo/steering-host.ts`](../src/lib/eneo/steering-host.ts), [`src/lib/mcp/steering-prompt.ts`](../src/lib/mcp/steering-prompt.ts).

## Managing Ladan data from Eneo

### From a published channel

A service whose capability scope includes `ingest` exposes `ingest_documents` on its runtime channel. The model passes one or more URLs, typically the signed download URLs Eneo mints for attached files, and Ladan fetches the bytes server-side (SSRF-guarded), stores them, and indexes them into the channel's collection so they become searchable through `search_knowledge`. This is the file-drop ingest path for a published service, and it needs no extra registration. The `file_workbench` capability's `ingest_urls` does the same for ephemeral, workspace-scoped analysis instead of durable knowledge (the tools mint and echo a `workspace_id` handle that survives fresh per-completion connections).

Both depend on Eneo minting a download URL, which requires object storage configured on the Eneo side. With no stored original Eneo passes extracted text only.

### Over the management mount

The **Management** mount at `/mcp/management` is a code-registered surface, never provisioned. Register it in Eneo by hand with a grant that carries the explicit `management` capability as the bearer (mint one with the management MCP's `create_api_key` or `bun run cli`). Such a grant gives the Eneo assistant Ladan's operator tools: create collections, add crawl and feed sources, link sources, trigger runs, and more. The capability is explicit-only, so granting it is itself an admin act, and every call is audit-logged with the api_key as actor.

`capture_document(collectionSlug, title, text)` lives on that mount and saves a document's **text** into a collection in one call. It ensures a dedicated "Captured documents" push source and upserts the document content-addressed, so re-capturing identical text does not duplicate. Use it for text the model composed, or when the deployment has no stored original to hand over as a URL.

`Source:` [`src/lib/mcp/system-mounts.ts`](../src/lib/mcp/system-mounts.ts), [`src/lib/mcp/tools/ingest-documents.ts`](../src/lib/mcp/tools/ingest-documents.ts), [`src/lib/auth/authz-context.ts`](../src/lib/auth/authz-context.ts), [`src/lib/mcp/tools/management/registry.ts`](../src/lib/mcp/tools/management/registry.ts), [`src/lib/commands/sources.ts`](../src/lib/commands/sources.ts).

## Limitations

The operator page carries a caveat card listing the Eneo-side-dependent behaviors. The rest of this section is the fuller engineering picture.

### Eneo-side

Capabilities Eneo lacks today. Each one costs Ladan a workaround. Track them upstream in the Eneo repo.

1. **Attachment originals need Eneo 2.2.** Questioning, summarizing, or indexing a file attached in Eneo chat depends on Eneo minting a signed download URL for the original ([PR #464](https://github.com/eneo-ai/eneo/pull/464)), which needs a stored original. Eneo 2.2 ships with S3 object storage, so the original is always kept. Older versions pass the extracted text only, leaving no URL for Ladan's ingest tools. This is the one caveat the operator UI shows.
2. **No programmatic API-key creation.** `POST /api/v1/api-keys` is session-only, so Ladan cannot self-provision the connection credential. _Workaround: the operator pastes a user-owned admin key created in Eneo's UI._
3. **MCP servers must be registered at the tenant root** before a space can enable them, which is why the first publication of any channel needs a user-owned key.
4. **The MCP-server update endpoint accepts no tool catalog**, and the tool-sync endpoint needs a stored credential. Together that freezes an SSO server's declared catalog at its create-time value. _Workaround: unpublish and publish again to re-declare it._
5. **No webhooks or event subscriptions.** There is only a SharePoint-specific webhook, so Ladan cannot react to "file uploaded" or "message sent". Any future Eneo-to-Ladan knowledge mirroring would have to poll.
6. **Personal chat needs the tenant switch on.** Eneo clears the personal-assistant policy's allowlist while "allow tools in the personal assistant" is off, so a server cannot be pre-seeded there, and Ladan does not flip tenant-wide governance (it would also drop web search and image generation). _Workaround: the channel stays registered and reads `surface_disabled` with a link to the Eneo page; an Eneo admin turns the switch on, then Sync._
7. **MCP `instructions` are dropped.** Eneo keeps `serverInfo` from `initialize` but not `instructions`, and never shows a server's description to the model, so in the personal chat only tool descriptions steer it. _Companion Eneo change: append each active server's instructions to the prompt after the per-turn toggle narrowing._
8. **No MCP Apps rendering.** Eneo does not implement the MCP Apps extension (SEP-1865), so the interactive result widgets behind the `resultUi` service policy (search cards, tabular grid, charts, see [MCP Apps](mcp-apps.md)) fall back to their text channel in Eneo chat: `create_chart` returns a markdown table, query results stay JSON text. Ladan detects the ui extension capability per connection, so widgets light up without a Ladan change once Eneo declares it.

### Ladan-side

Behavior Ladan has not built yet.

1. **Forwarded identity headers are ignored.** Eneo [PR #542](https://github.com/eneo-ai/eneo/pull/542) added per-server `forward_identity`, sending `X-Eneo-User-*`, `X-Eneo-Role`, and `X-Eneo-Tenant-*` to the remote server. Ladan does not consume them. Eneo never overwrites `Authorization`, so that identity is asserted rather than verified. An [SSO channel](#per-user-sso-provisioning-enterprise_oauth-channels) delivers a verified identity through ID-JAG and is the better path where a shared IdP exists.
2. **Re-sync never prunes.** The space and assistant wiring is union-only, so a `tool_id` that has since disappeared stays listed on the assistant until teardown.
3. **Drift is grant-only.** Changes made inside Eneo are invisible to the sync badge. See [Drift and re-sync](#drift-and-re-sync).
4. **No pull of Eneo-held knowledge.** See the design note below.
5. **A mixed channel re-syncs its last surface.** A channel enabled on both a space and the personal chat re-runs the surface it was last published to; the shared registration refresh covers the bearer for both, and the policy union is sticky.

`Source:` [`src/lib/eneo/compatibility.ts`](../src/lib/eneo/compatibility.ts), [`src/lib/eneo/server-registration.ts`](../src/lib/eneo/server-registration.ts), [`src/lib/schemas/provisioning.ts`](../src/lib/schemas/provisioning.ts).

## Pulling knowledge from Eneo (design note)

Three candidate integration points exist for getting Eneo-held knowledge into Ladan. None of them ships. This section records the comparison.

1. **External knowledge provider, Eneo-driven.** Eneo's proposed external-knowledge-server concept, where Eneo creates a collection per source and adds documents through `ingest_documents`. Requires the unreleased Eneo provider concept, and Ladan would need to rebuild the provisioning endpoints it once carried for this.
2. **Pull from Eneo, Ladan-driven.** A Ladan source type that polls Eneo's existing read APIs: `/api/v1/files/` plus `/api/v1/files/{id}/signed-url/` for original bytes, and `/api/v1/info-blobs/` (also listable per group and per space) for extracted text. These endpoints exist in released Eneo and the stored connection's key already authenticates them, but Ladan's Eneo client implements none of them today. Eneo would stay the system of record and the operator would curate knowledge in Eneo spaces. The gap: Eneo has no webhooks, so this polls on an interval.
3. **Push into Ladan, Eneo-driven.** Eneo pushes documents into Ladan's generic [push ingestion API](./push-ingestion.md). The Ladan surface exists today, but the pusher is Eneo-side work.

Option 2 is the only one that works against a released Eneo with no Eneo-side changes.

`Source:` [`docs/push-ingestion.md`](./push-ingestion.md).
