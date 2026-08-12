# Add Ladan to Eneo (native MCP provisioning)

[Eneo](https://github.com/sundsvallai/eneo) (the Sundsvall/Intric municipal AI platform) registers external **MCP servers over Streamable HTTP** natively, exactly the protocol Ladan serves at `/mcp/runtime/{channelRef}`. Unlike the [OpenWebUI integration](./openwebui.md) (which needs Ladan's OpenAPI projection and a Python file-bridge), an Eneo integration registers a channel's runtime endpoint directly. No projection, no bridge.

Ladan drives the whole setup by **publishing a service to an Eneo destination**: it registers the channel's runtime endpoint at Eneo's tenant root, pushes the channel's own bearer as the credential, enables the server on a space and assistant, and writes a steering prompt into the assistant. One registration per channel: a grant backs exactly one channel, so a team's chat gets exactly that service's knowledge.

This integration is a self-contained module (`src/lib/eneo/**`) with its own admin surface at **Ladan ▸ Integrations ▸ Eneo**. Eneo is one consumer of Ladan's standard MCP surface. There is no Eneo-specific code in Ladan's core MCP/auth paths.

## Compatibility with released Eneo

The matrix below states what runs against a released Eneo today. The same matrix is shown on Ladan ▸ Integrations ▸ Eneo, and any surface with an unmet dependency carries an **Experimental** label in the UI.

| Surface                                         | Status        | Needs                                                                                                                                                                                   |
| ----------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Publish a service to a space                    | Works today   | Eneo's spaces / assistants / mcp-servers APIs (released). Needs a [user-owned admin key](#eneo-api-key-permission-levels).                                                              |
| Knowledge tools over provisioned servers        | Works today   | Plain `tools/call` (released)                                                                                                                                                           |
| Steering prompt                                 | Works today   | Written into the assistant on provisioning; the `get_grant_steering_prompt` management op returns the same text for copy-paste.                                                         |
| Deferring to Eneo's own knowledge tools         | Works today   | Eneo [#538](https://github.com/eneo-ai/eneo/pull/538) / [#700](https://github.com/eneo-ai/eneo/pull/700) for the built-in tools. Ladan's prompt defers whether or not they are present. |
| File workbench from Eneo                        | Needs storage | Eneo [#464](https://github.com/eneo-ai/eneo/pull/464) plus object storage configured, so an attachment gets a download URL                                                              |
| File ingest from Eneo chat (`ingest_documents`) | Needs storage | Same: no stored original means extracted text only, and no URL to hand over                                                                                                             |

`Source:` [`src/lib/eneo/compatibility.ts`](../src/lib/eneo/compatibility.ts).

## Eneo API key permission levels

Ladan calls Eneo's `/api/v1` admin API with the **single key stored on the connection** (`X-API-Key`). What that key may do is decided by three properties Eneo records on it, so set all three when you mint it in Eneo:

- **Scope** (`scope_type`) — use `tenant`. A tenant-scoped key acts on every space in the tenant. (Eneo derives a per-space role from the scope too: `tenant` covers all spaces, `space` only its own space, `assistant`/`app` only the parent space.)
- **Permission** (`permission`) — use `admin`. Every MCP-server catalog call is gated `@validate_permissions(ADMIN)`, and the per-space role is derived from the permission (`read` → viewer, `write` → editor, `admin` → space-admin). `admin` is the only level that satisfies both the catalog calls and editing spaces/assistants.
- **Ownership** — make it **user-owned**, not a service key. Eneo (v2.0.0+, [PR #410](https://github.com/eneo-ai/eneo/pull/410)) rejects _service_ keys on every endpoint that **creates** a resource (`require_user_for_creation`): registering a new MCP server, creating a space, and creating an assistant. A service-owned key can still read, update, sync, approve, delete, and re-point resources that already exist.

**Net: a tenant-scoped, `admin`, user-owned key does everything Ladan needs** — create and update. A service-owned `admin` key works only when nothing new has to be created (re-provisioning over MCP servers, spaces, and assistants that already exist). Because Ladan registers an MCP server at Eneo's tenant root on every first provisioning (`server-registration.ts`), and that registration is a _create_, the first run needs the user-owned key — there is no service-key-only path for it.

Per Eneo call Ladan makes:

| Eneo call (method + path)                                          | Used by                    | Permission | User-owned?      |
| ------------------------------------------------------------------ | -------------------------- | ---------- | ---------------- |
| `POST /mcp-servers/` — register a server (declared tool catalog)   | provisioning               | `admin`    | **Yes** (create) |
| `POST /mcp-servers/{id}/` — update a server                        | re-provision               | `admin`    | No               |
| `POST /mcp-servers/settings/{id}/` — push tenant credential        | provisioning               | `admin`    | No               |
| `POST /mcp-servers/{id}/tools/sync/` — sync tools                  | bearer re-provision        | `admin`    | No               |
| `POST /mcp-servers/{id}/tools/review/approve-all/` — approve tools | bearer re-provision        | `admin`    | No               |
| `GET /mcp-servers/`, `GET /mcp-servers/{id}/tools/`                | provisioning               | `admin`    | No               |
| `DELETE /mcp-servers/{id}/` — remove a server                      | unprovision                | `admin`    | No               |
| `GET /spaces/`, `GET /spaces/{id}/`                                | provisioning               | `read`+    | No               |
| `PATCH /spaces/{id}/` — enable servers on the space                | provisioning               | `write`+   | No               |
| `POST /spaces/` — create a space                                   | provisioning (create-mode) | space role | **Yes** (create) |
| `POST /spaces/{id}/applications/assistants/` — create an assistant | provisioning (create-mode) | `write`+   | **Yes** (create) |
| `GET /assistants/{id}/`                                            | provisioning               | `read`+    | No               |
| `POST /assistants/{id}/` — enable servers + tools                  | provisioning               | `write`+   | No               |

The `read`/`write`/`admin` levels are the per-space role the tenant-scoped key resolves to, so a `tenant` + `admin` key satisfies the highest cell in the table — it is the one to mint. Requirements ground-truthed against Eneo's backend (`mcp_servers/.../mcp_server_router.py` + `mcp_server_service.py` for `@validate_permissions(ADMIN)`, `spaces/api/space_router.py` + `assistants/api/assistant_router.py`, `authentication/auth_dependencies.py` for `require_user_for_creation`, and `actors/.../space_actor.py` for `_get_api_key_role`). `Source:` [`src/lib/eneo/client.ts`](../src/lib/eneo/client.ts), [`src/lib/eneo/server-registration.ts`](../src/lib/eneo/server-registration.ts), [`src/lib/eneo/provision-grant.ts`](../src/lib/eneo/provision-grant.ts).

## Credential validation

A stored connection is only useful while Eneo still accepts its key. A revoked or expired key stays invisible until something fails on it. Ladan checks in three places, all through one probe: a single authenticated `GET /spaces/` against the connection.

**On save.** `create_eneo_connection` and `update_eneo_connection` run the probe before writing the row. A refused or unreachable credential fails the call and stores nothing, so a persisted connection is one that worked at least once. An update re-validates only when the key or the base URL changes. Renaming the label still works while the instance is down.

**On the integration page.** Each connection card probes on render and shows one of four states under the header: the key works (with the number of spaces it sees), Eneo refused the key, nothing answered at the base URL, or the instance returned something unreadable. Each failing state names the fix instead of the HTTP status.

**In the service builder.** The destination step loads its space picker through the same path. A refused key renders in place as a classified alert with a retry and a link back to Integrations ▸ Eneo, rather than a toast carrying Eneo's raw response body.

Classification stays vendor-neutral. The thin HTTP clients throw `IntegrationAuthError` on 401 and 403, and `IntegrationUnreachableError` on a socket-level failure. Every surface branches on those two types instead of re-reading status codes. Operator UI renders translated copy per reason (`Integrations.health.*`). The management MCP tools return the stable English `reason` and `detail`.

Probe a stored connection at any time with the `probe_eneo_connection` management tool.

`Source:` [`src/lib/integrations/connection-probe.ts`](../src/lib/integrations/connection-probe.ts), [`src/lib/eneo/connection.ts`](../src/lib/eneo/connection.ts), [`src/lib/commands/eneo.ts`](../src/lib/commands/eneo.ts), [`src/lib/net/integration-fetch.ts`](../src/lib/net/integration-fetch.ts).

## Prerequisites

1. **A Ladan service scoped to some knowledge.** Build a service (Ladan ▸ Tjänster) over the kunskapsytor you want the Eneo assistant to search. Publishing it with an Eneo destination mints the channel and its grant for you: there is no separate grant step. On an `api_key` channel Eneo authenticates with the channel's static bearer.
2. **An Eneo API key.** In Eneo, create a **user-owned admin key** (`X-API-Key`, `permission=ADMIN`, `scope_type=tenant`, ownership = a user, not a service key). Ladan uses it to call Eneo's `/api/v1` admin API on your behalf. See [Eneo API key permission levels](#eneo-api-key-permission-levels) for exactly why each property is needed — in short, registering an MCP server is a _create_, which Eneo refuses for service-owned keys.

   > Eneo blocks API-key creation over its API (`POST /api/v1/api-keys` requires an interactive session), so Ladan cannot self-provision this key. You create it in Eneo's UI and paste it into Ladan. See [Eneo-side limitations](#eneo-side-limitations).

3. **Reachability.** Eneo's backend must be able to reach Ladan's `PUBLIC_BASE_URL` to call the exposed tools.

## Setup

1. **Add the connection.** Ladan ▸ Integrations ▸ Eneo ▸ **New connection**. Enter a label, Eneo's base URL, and the admin key. Ladan validates the pair against the live instance before storing it (see [Credential validation](#credential-validation)), so a key Eneo refuses never reaches the database. The key is AES-GCM encrypted at rest. Only its last 4 characters are shown afterwards.
2. **Publish a service with an Eneo destination** (see [Publish a service to an Eneo space](#publish-a-service-to-an-eneo-space) below). Once published, the channel appears under **Provisioned grants** on the connection card, with its space, assistant, exposed endpoint, and a sync-status badge. **Sync all** re-pushes every provisioned channel on the connection.
3. Ask the assistant a question that needs the knowledge. Eneo calls Ladan's `search_knowledge` (and any other exposed tools) and grounds its answer.

## Publish a service to an Eneo space

Publishing takes one Ladan service and wires exactly its knowledge into one Eneo space and assistant, so a team can chat against it immediately. The channel's grant becomes the bearer (1:1 with the target), so it cannot also back another target.

Do it from the service builder's **Destination** step (or the day-two publish dialog on the service page). Pick the **Eneo** destination, then:

- **Space** — an existing space, or a new one by name.
- **Assistant** — an existing assistant in that space, a new one by name, or none (enable the tools at the space level only).

What Ladan does for the service's channel (one Eneo server, one URL):

1. **Register the channel's runtime endpoint at Eneo's root** with a single `POST /api/v1/mcp-servers/` that carries the channel's **declared tool catalog**, plus a settings push installing the grant's own rotated bearer (`src/lib/eneo/server-registration.ts`). Ladan computes the catalog from the channel's real authenticated `tools/list` (`src/lib/mcp/wire-tool-catalog.ts`), so the declared names match the wire exactly; Eneo's runtime exposes the intersection of the declared catalog and the live list. Re-provisioning a bearer channel reuses the Eneo row and converges its tools with `tools/sync` + approve-all instead (that works headlessly because Eneo authenticates the sync with the stored bearer).
2. **Enable on the space** (`PATCH /api/v1/spaces/{id}/`, `mcp_servers` unioned with whatever the space already has).
3. **Enable on the assistant** (`POST /api/v1/assistants/{id}/`, `mcp_servers` + `mcp_tools` unioned), when an assistant is targeted. The same call also **pushes the per-grant steering prompt** into the assistant's system prompt, inside a Ladan-fenced section (`===== LADAN KNOWLEDGE TOOLS … =====`) so any operator-authored prompt around it is preserved. This is the same shared marker-upsert flow OpenWebUI provisioning uses — re-provisioning refreshes only that section. So with an assistant targeted, [steering](#steering-the-assistant) is automatic; the copy-paste is the fallback for the space-only case.

The grant's token is **rotated** to obtain the bearer (Ladan never stores grant cleartext). **Unprovision** removes Ladan's server + tools from the assistant and space, strips the fenced steering section from the assistant's prompt, deletes the registered Eneo MCP server, and rotates the grant again — leaving the channel active and re-provisionable. Spaces and assistants Ladan created are left in place (they may hold operator customizations).

Eneo keys MCP servers by URL, and a runtime URL belongs to exactly one grant, so a collision only fires on a double-publish race for the same channel. Ladan rejects it rather than silently replacing the installed key.

> **Provisioning needs a user-owned Eneo key.** Eneo's `require_user_for_creation` gate blocks _service_ keys from creating resources. Even attaching to an **existing** space + assistant still registers the channel's runtime endpoint at Eneo's tenant root first (`POST /mcp-servers/`), and that registration is a _create_ — so any first provisioning needs a user-owned tenant-admin key. Creating a new space/assistant likewise needs it (the created resource is owned by that user). A service-owned key only suffices when every MCP server, space, and assistant already exists (re-provisioning). See [Eneo API key permission levels](#eneo-api-key-permission-levels).
>
> **Today's flow is admin-rooted.** Every MCP server must be registered at the tenant root before it can be enabled on a space. Eneo's roadmap is to let MCP servers be added directly to a space; when that lands, only `server-registration.ts` changes — the rest of the choreography is unaffected.

This is also available as management MCP ops (`provision_grant_to_target` with `type: "eneo"`, `unprovision_grant_from_target`, `list_provisionable_spaces`, `list_provisionable_assistants`, `list_eneo_connections`, `create_eneo_connection`, …), so an agent — including the in-app assistant chat — can drive the whole setup. See [Management MCP server](management-mcp.md). `Source:` [`src/lib/eneo/provision-grant.ts`](../src/lib/eneo/provision-grant.ts), [`src/lib/commands/provisioning.ts`](../src/lib/commands/provisioning.ts), [`src/lib/commands/eneo.ts`](../src/lib/commands/eneo.ts).

### Per-user SSO provisioning (enterprise_oauth channels)

A channel in `enterprise_oauth` mode rejects static bearers. Callers present per-user JWTs minted by Ladan's [embedded authorization server](./oauth.md). Eneo consumes such a channel through its **SSO (via organisationens IdP)** auth type. Its token broker runs the two-leg ID-JAG exchange per signed-in user (IdP session → signed assertion → Ladan-minted access token), so each Eneo user reaches Ladan as their verified self instead of through one shared key.

Provisioning handles this automatically. For an `enterprise_oauth` channel, Ladan registers the Eneo server with `auth_scope: per_user`, `exchange_protocol: id_jag`, `expected_idp_issuer` (from `IDJAG_TRUSTED_ISSUER`, falling back to `OAUTH_ISSUER`), and the channel's audience as the resource identifier (`OAUTH_AUDIENCE` when set, otherwise the channel URL). It stores **no credential**, and the channel's grant is not rotated. That grant supplies the collection ceiling and ABAC bindings each verified user is narrowed against. There is no separate backing-grant record. Unprovision removes the registration. A channel carries exactly one `credential_mode`, so each registration is either bearer or SSO, never both: to serve both audiences, publish two channels.

Prerequisites, all on the identity side:

- The shared IdP must mint ID-JAG assertions for Eneo (an Okta Cross App Access-style federation client), and Ladan must trust that issuer (`IDJAG_TRUSTED_ISSUER`, optionally `IDJAG_ALLOWED_CLIENT_IDS`).
- Eneo users must sign in through that IdP. The broker exchanges their session's ID token.
- The Eneo deployment must run with `MCP_OAUTH_ENABLED=true`, or the SSO create call returns 501.

Registration is a single `POST /mcp-servers/` carrying the declared tool catalog, so no admin-time probe or tool sync ever runs against the SSO channel (those authenticate with stored credentials, which SSO servers do not have). At runtime Eneo exposes the intersection of the declared catalog and each signed-in user's live authenticated `tools/list`, so per-user ABAC narrowing still applies. One limitation remains: Eneo's update endpoint accepts no catalog, so a changed tool surface on an already-registered SSO server does not propagate on re-provision. Unprovision and provision again to re-declare it.

`Source:` [`src/lib/eneo/provision-grant.ts`](../src/lib/eneo/provision-grant.ts), [`src/lib/eneo/server-registration.ts`](../src/lib/eneo/server-registration.ts), [`src/lib/mcp/grant-connections.ts`](../src/lib/mcp/grant-connections.ts).

## Steering the assistant

A capable model left to itself answers org-specific questions from its training data and never calls a tool, exactly wrong for a grounded assistant. To fix that, the assistant needs one instruction: **use the tools, don't answer from memory.** Ladan gives you this three ways:

- **Automatic (provisioning).** When you [publish a service to an Eneo space](#publish-a-service-to-an-eneo-space) **with an assistant targeted**, Ladan writes the steering prompt straight into that assistant's system prompt, in a Ladan-fenced section that leaves any operator prompt around it intact (the same flow OpenWebUI provisioning uses). No copy-paste, no reliance on the host folding in `instructions`.
- **Automatic (MCP `instructions`).** Every Ladan server returns a per-grant **steering prompt** in the MCP `initialize` response, built from exactly the tools the grant exposes (files, ask_user, discovery, …). A host that folds `instructions` into its system prompt picks this up with no extra step. Whether Eneo surfaces `instructions` to its model is an Eneo-side behaviour. Confirm it on your instance.
- **Copy-paste.** The `get_grant_steering_prompt` management op returns the same generated prompt for any channel grant. Paste it into the Eneo assistant's system prompt. It is regenerated from what the channel exposes, so re-copy it after you change the service's scope.

The prompt is English (an LLM instruction, like tool descriptions). It tells the model to answer in the user's language, so Swedish end-users still get Swedish answers. `Source:` [`src/lib/mcp/steering-prompt.ts`](../src/lib/mcp/steering-prompt.ts), [`docs/consuming-servers.md`](./consuming-servers.md).

### Coexisting with Eneo's own knowledge

Eneo retrieves from its own attached knowledge. An assistant with collections, websites, or integration knowledge attached in `knowledge_mode: tool` gets a loopback MCP server exposing `search_knowledge`, `describe_source`, `read_source`, and `list_knowledge_sources`, plus a system-prompt block declaring that those built-in tools take precedence over every other server's, including servers whose tools carry similar names. Ladan ships a `search_knowledge` of its own, so a prompt written for a host with no knowledge would compete for the same questions.

The version Ladan **writes into an assistant** is therefore built differently from the copy-paste one. It:

- **never claims the assistant's identity.** No `You are an assistant for …` sentence. Ladan's section is appended after the operator's own prompt, so an identity line there would win on recency and replace the persona the operator wrote.
- **puts Eneo's retrieval first.** Ladan's tools are declared an additional source: reach for them when the question falls outside the assistant's own sources, when Eneo's search returned nothing or answered only part, or when the task needs something only Ladan has. When the assistant already holds knowledge, the block names Eneo's tools and sources outright.
- **names the tool prefix.** Eneo proxies a remote server's tools as `{sanitized_server_name}__{tool}`, so the block states the prefix once and tells the model to match on the suffix and never confuse a Ladan tool with a same-named built-in one.
- **stops claiming every attachment.** Files go through Ladan's ingest tools when the file is tabular, is audio, was too large to be inlined, or when you want Ladan's citations. Otherwise the model answers from the text Eneo already inlined.
- **does not dead-end.** An empty Ladan result sends the model on to the other tools that could cover the question, matching Eneo's own fallback rule, instead of reporting failure immediately.

The copy-paste prompt and the MCP `instructions` field are unchanged by this — they target hosts Ladan knows nothing about.

**Re-sync after changing the assistant's knowledge.** The block is generated from what the assistant held at provision time and does not refresh itself. The precedence rule ships unconditionally, so attaching an Eneo collection later still leaves the model correctly steered — but the concrete "your own sources are X, searchable with Y" paragraph only appears after a re-sync. Drift detection does not flag this: it compares the grant's own shape, not Eneo's state.

`Source:` [`src/lib/eneo/steering-host.ts`](../src/lib/eneo/steering-host.ts), [`src/lib/mcp/steering-prompt.ts`](../src/lib/mcp/steering-prompt.ts).

## Managing Ladan data from Eneo

Two paths let an Eneo assistant add and manage knowledge in Ladan. Both run over the **Management** mount at `/mcp/management`, reached directly by a grant carrying the explicit `management` capability. The mount is never provisioned: register it in Eneo by hand with such a grant as the bearer (mint one via the management MCP's `create_api_key` or `bun run cli`).

### Control plane

A grant carrying the `management` capability gives the Eneo assistant Ladan's operator tools: create collections, add crawl/feed sources, link sources, trigger runs, and more. The capability is explicit-only, so the assistant holds admin authority over the management commands (granting it is itself an admin act), and every call is audit-logged with the api_key as actor. `Source:` [`src/lib/auth/authz-context.ts`](../src/lib/auth/authz-context.ts), [`src/lib/mcp/tools/management/registry.ts`](../src/lib/mcp/tools/management/registry.ts).

### Capturing a document from chat

`capture_document(collectionSlug, title, text)` saves a document's text into a collection in one call. It ensures a dedicated "Captured documents" push source and upserts the document (content-addressed, so re-capturing identical text is idempotent). It is the realistic file-drop ingest path: when an Eneo user attaches a file and asks to add it to the knowledge base, the assistant passes the text it sees.

**Text or original bytes.** `capture_document` takes the text the model sees, which is all a remote tool used to receive. Eneo [PR #464](https://github.com/eneo-ai/eneo/pull/464) changed that: an attachment whose original is durably stored is also surfaced to the model as a signed download URL, meant to be passed to a URL-accepting MCP tool. Ladan's ingest tools accept exactly that, so on a deployment with object storage configured the assistant can hand over the original file (PDF/DOCX/CSV fidelity) instead of relayed text, and the [steering prompt](#coexisting-with-eneos-own-knowledge) tells it to. `capture_document` remains the path for text the model composed or for a deployment without stored originals. `Source:` [`captureDocumentCommand` in `src/lib/commands/sources.ts`](../src/lib/commands/sources.ts), [`captureDocumentToCollection` in `src/lib/data-sources/documents.ts`](../src/lib/data-sources/documents.ts).

## Eneo-side limitations

Best-practice integration capabilities Eneo lacks today. Each would let Ladan drop a workaround. Track them upstream in the Eneo repo.

1. **First-class file-upload / ingest path.** Eneo leans on Ladan for durable document ingest. A native upload/ingest surface would make the data-management story symmetric.
2. **Programmatic API-key creation.** `POST /api/v1/api-keys` is session-only, so Ladan can't self-provision the connection credential. _Workaround: operator pastes a user-owned admin key created in Eneo._
3. **Webhooks / event subscriptions.** No generic event mechanism (only a SharePoint-specific webhook), so Ladan cannot react to "file uploaded" / "message sent". That reaction is required for any future Eneo-to-Ladan knowledge mirroring.
4. **Consuming forwarded identity headers.** Eneo [PR #542](https://github.com/eneo-ai/eneo/pull/542) added per-server `forward_identity`, sending `X-Eneo-User-*`, `X-Eneo-Role`, and `X-Eneo-Tenant-*` to the remote server. This is an open item on **Ladan's** side, not Eneo's: Ladan does not consume the headers today (the end-user-identity path was removed). Eneo never overwrites `Authorization`, so the identity is asserted rather than verified — an [SSO channel](#per-user-sso-provisioning-enterprise_oauth-channels) delivers a verified one through ID-JAG and is the better path where a shared IdP exists.

**Closed:** file references to MCP tools. Eneo [PR #464](https://github.com/eneo-ai/eneo/pull/464) surfaces each attachment's original as a signed download URL the model can hand to a URL-accepting tool, which is what Ladan's ingest tools take. It needs object storage configured on the Eneo side: with no stored original, Eneo passes extracted text only and mints no URL.

## Pulling knowledge from Eneo (design note)

Three candidate integration points exist for getting Eneo-held knowledge into Ladan. None of the code ships today. This section records the comparison.

1. **External knowledge provider (Eneo-driven).** Eneo's proposed external-knowledge-server concept, where Eneo creates a collection per source and adds documents through `ingest_documents`. Requires the unreleased Eneo provider concept; Ladan would need to rebuild the provisioning endpoints it once carried for this.
2. **Pull from Eneo (Ladan-driven).** A Ladan source type that polls Eneo's existing read APIs: `/api/v1/files/` plus `/api/v1/files/{id}/signed-url/` for original bytes, and `/api/v1/info-blobs/` (also listable per group and per space) for extracted text. These endpoints exist in released Eneo, and the stored connection's key already authenticates them. Eneo stays the system of record and the operator curates knowledge in Eneo spaces. The gap: Eneo has no webhooks (limitation 4), so this polls on an interval.
3. **Push into Ladan (Eneo-driven).** Eneo pushes documents into Ladan's generic [push ingestion API](./push-ingestion.md). The Ladan surface exists today, but the pusher is Eneo-side work.

Option 2 is the only one that works against a released Eneo with no Eneo-side changes.

`Source:` [`src/lib/eneo/client.ts`](../src/lib/eneo/client.ts), [`docs/push-ingestion.md`](./push-ingestion.md).

## Not yet supported

- **Eneo-to-Ladan knowledge mirroring** (syncing Eneo's own collections/files into Ladan). See [Pulling knowledge from Eneo](#pulling-knowledge-from-eneo-design-note) for the candidate designs. Event-driven sync depends on Eneo webhooks (gap 4), polling does not.
