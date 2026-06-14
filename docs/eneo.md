# Add Ladan to Eneo (native MCP pairing)

[Eneo](https://github.com/sundsvallai/eneo) (the Sundsvall/Intric municipal AI platform) registers external **MCP servers over Streamable HTTP** natively, exactly the protocol Ladan serves at `/mcp/{slug}`. Unlike the [OpenWebUI integration](./openwebui.md) (which needs Ladan's OpenAPI projection and a Python file-bridge), an Eneo integration registers Ladan's MCP endpoints directly. No projection, no bridge.

Ladan drives the whole setup from one **Pair** action on a stored Eneo connection: it mints a scoped callback API key, registers each chosen Ladan MCP server in Eneo, pushes the key as the server's bearer credential, and syncs + approves the server's tools.

This integration is a self-contained module (`src/lib/eneo/**`) with its own admin surface at **Ladan ▸ Integrations ▸ Eneo**. Eneo is one consumer of Ladan's standard MCP surface. There is no Eneo-specific code in Ladan's core MCP/auth paths.

> **Two directions.** This document covers independent integrations on the same admin page:
>
> 1. **[Add Ladan's MCP servers to Eneo (pairing)](#prerequisites)**: _Ladan_ drives the setup, registering pre-existing Ladan MCP servers inside Eneo (tenant-wide) from a stored connection.
> 2. **[Provision a grant to an Eneo space](#provision-a-grant-to-an-eneo-space)**: _Ladan_ drives a narrower, turnkey setup — it provisions one **grant** to one Eneo **space** (and optionally an assistant), so a specific team's chat gets exactly that grant's knowledge.

## Compatibility with released Eneo

Parts of this integration target Eneo capabilities that exist only on unreleased Eneo branches. The matrix below states what runs against a released Eneo today. The same matrix is shown on Ladan ▸ Integrations ▸ Eneo, and the unreleased-dependent surfaces carry an **Experimental** label in the UI.

| Surface                                         | Status       | Needs                                                                                                                      |
| ----------------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Pairing (register Ladan servers in Eneo)        | Works today  | Eneo's `/api/v1/mcp-servers` admin API (released). Needs a [user-owned admin key](#eneo-api-key-permission-levels).        |
| Knowledge tools over paired servers             | Works today  | Plain `tools/call` (released)                                                                                              |
| Steering prompt                                 | Works today  | Copy-paste always works. The MCP `instructions` route depends on the Eneo host.                                            |
| Provision a grant to a space                    | Works today  | Eneo's spaces / assistants / mcp-servers APIs (released). Needs a [user-owned admin key](#eneo-api-key-permission-levels). |
| Identity forwarding (per-user access)           | Experimental | Eneo [PR #464](https://github.com/eneo-ai/eneo/pull/464) (`forward_identity`), unreleased                                  |
| File workbench from Eneo                        | Experimental | Eneo staging files or handing file URLs to tools, unreleased                                                               |
| File ingest from Eneo chat (`ingest_documents`) | Experimental | Eneo handing signed file URLs to the model, unreleased                                                                     |

Pairing sends `forward_identity: true` for every registered server. A released Eneo ignores the unknown field, which is harmless. The flag becomes active once Eneo ships PR #464.

`Source:` [`src/lib/eneo/compatibility.ts`](../src/lib/eneo/compatibility.ts).

## Eneo API key permission levels

Ladan calls Eneo's `/api/v1` admin API with the **single key stored on the connection** (`X-API-Key`), for both pairing and grant provisioning. What that key may do is decided by three properties Eneo records on it, so set all three when you mint it in Eneo:

- **Scope** (`scope_type`) — use `tenant`. A tenant-scoped key acts on every space in the tenant. (Eneo derives a per-space role from the scope too: `tenant` covers all spaces, `space` only its own space, `assistant`/`app` only the parent space.)
- **Permission** (`permission`) — use `admin`. Every MCP-server catalog call is gated `@validate_permissions(ADMIN)`, and the per-space role is derived from the permission (`read` → viewer, `write` → editor, `admin` → space-admin). `admin` is the only level that satisfies both the catalog calls and editing spaces/assistants.
- **Ownership** — make it **user-owned**, not a service key. Eneo (v2.0.0+, [PR #410](https://github.com/eneo-ai/eneo/pull/410)) rejects _service_ keys on every endpoint that **creates** a resource (`require_user_for_creation`): registering a new MCP server, creating a space, and creating an assistant. A service-owned key can still read, update, sync, approve, delete, and re-point resources that already exist.

**Net: a tenant-scoped, `admin`, user-owned key does everything Ladan needs** — pairing and provisioning, create and update. A service-owned `admin` key works only when nothing new has to be created (re-pairing or re-provisioning over MCP servers, spaces, and assistants that already exist). Because Ladan registers an MCP server at Eneo's tenant root on every first pairing or provisioning (`server-registration.ts`), and that registration is a _create_, the first run of either flow needs the user-owned key — there is no service-key-only path for it.

Per Eneo call Ladan makes:

| Eneo call (method + path)                                          | Used by                    | Permission | User-owned?      |
| ------------------------------------------------------------------ | -------------------------- | ---------- | ---------------- |
| `POST /mcp-servers/` — register a server                           | pairing + provisioning     | `admin`    | **Yes** (create) |
| `POST /mcp-servers/{id}/` — update a server                        | pairing + provisioning     | `admin`    | No               |
| `POST /mcp-servers/settings/{id}/` — push tenant credential        | pairing + provisioning     | `admin`    | No               |
| `POST /mcp-servers/{id}/tools/sync/` — sync tools                  | pairing + provisioning     | `admin`    | No               |
| `POST /mcp-servers/{id}/tools/review/approve-all/` — approve tools | pairing + provisioning     | `admin`    | No               |
| `GET /mcp-servers/`, `GET /mcp-servers/{id}/tools/`                | pairing + provisioning     | `admin`    | No               |
| `DELETE /mcp-servers/{id}/` — remove a server                      | unpair + unprovision       | `admin`    | No               |
| `GET /spaces/`, `GET /spaces/{id}/`                                | provisioning               | `read`+    | No               |
| `PATCH /spaces/{id}/` — enable servers on the space                | provisioning               | `write`+   | No               |
| `POST /spaces/` — create a space                                   | provisioning (create-mode) | space role | **Yes** (create) |
| `POST /spaces/{id}/applications/assistants/` — create an assistant | provisioning (create-mode) | `write`+   | **Yes** (create) |
| `GET /assistants/{id}/`                                            | provisioning               | `read`+    | No               |
| `POST /assistants/{id}/` — enable servers + tools                  | provisioning               | `write`+   | No               |

The `read`/`write`/`admin` levels are the per-space role the tenant-scoped key resolves to, so a `tenant` + `admin` key satisfies the highest cell in the table — it is the one to mint. Requirements ground-truthed against Eneo's backend (`mcp_servers/.../mcp_server_router.py` + `mcp_server_service.py` for `@validate_permissions(ADMIN)`, `spaces/api/space_router.py` + `assistants/api/assistant_router.py`, `authentication/auth_dependencies.py` for `require_user_for_creation`, and `actors/.../space_actor.py` for `_get_api_key_role`). `Source:` [`src/lib/eneo/client.ts`](../src/lib/eneo/client.ts), [`src/lib/eneo/server-registration.ts`](../src/lib/eneo/server-registration.ts), [`src/lib/eneo/provision-grant.ts`](../src/lib/eneo/provision-grant.ts).

## Add Ladan's MCP servers to Eneo (pairing)

The rest of this document covers the reverse direction: Ladan registering its own MCP servers inside Eneo from a stored connection.

## Prerequisites

1. **A Ladan MCP server to expose.** Create one from a template under `/mcp-servers` (e.g. the `knowledge` template bound to a Collection). Eneo authenticates with a static bearer, so `oauth`-mode servers cannot be exposed.
2. **An Eneo API key.** In Eneo, create a **user-owned admin key** (`X-API-Key`, `permission=ADMIN`, `scope_type=tenant`, ownership = a user, not a service key). Ladan uses it to call Eneo's `/api/v1` admin API on your behalf. See [Eneo API key permission levels](#eneo-api-key-permission-levels) for exactly why each property is needed — in short, registering an MCP server is a _create_, which Eneo refuses for service-owned keys.

   > Eneo blocks API-key creation over its API (`POST /api/v1/api-keys` requires an interactive session), so Ladan cannot self-provision this key. You create it in Eneo's UI and paste it into Ladan. See [Eneo-side limitations](#eneo-side-limitations).

3. **Reachability.** Eneo's backend must be able to reach Ladan's `PUBLIC_BASE_URL` to sync tools.

## Setup

1. **Add the connection.** Ladan ▸ Integrations ▸ Eneo ▸ **New connection**. Enter a label, Eneo's base URL, and the service key. The key is AES-GCM encrypted at rest. Only its last 4 characters are shown afterwards.
2. **Pair.** On the connection, click **Pair** and select the MCP servers to register in Eneo. Each gets an editable **Name in Eneo** (defaults to `Ladan · {server name}`, blank keeps the default). Include the **Management** (control-plane) server to manage Ladan data from inside Eneo (see below). Submit. **Manage** (on a paired connection) reopens this dialog to change the selection, rename servers, and re-push their settings.

   > Everything in this flow is also available as management MCP ops (`list_eneo_connections`, `create_eneo_connection`, `pair_eneo_connection`, …), so an agent — including the in-app assistant chat — can set up or tear down an Eneo integration. See [Management MCP server](management-mcp.md).

3. **Attach in Eneo.** Pairing registers + approves the servers but does not wire them into assistants. In Eneo, open the assistant you want and attach the registered MCP server(s) and their tools.
4. **Steer the assistant** (recommended). Paste the steering prompt into the assistant (see below).
5. Ask the assistant a question that needs the knowledge. Eneo calls Ladan's `search_knowledge` (and any other exposed tools) and grounds its answer.

## Steering the assistant

A capable model left to itself answers org-specific questions from its training data and never calls a tool, exactly wrong for a grounded assistant. To fix that, the assistant needs one instruction: **use the tools, don't answer from memory.** Ladan gives you this two ways:

- **Automatic (MCP `instructions`).** Every Ladan server returns a per-grant **steering prompt** in the MCP `initialize` response, built from exactly the tools that pairing exposes (files, ask_user, discovery, …). A host that folds `instructions` into its system prompt picks this up with no extra step. Whether Eneo surfaces `instructions` to its model is an Eneo-side behaviour. Confirm it on your instance. If it doesn't, use the copy-paste below.
- **Automatic (provisioning).** When you [provision a grant to an Eneo space](#provision-a-grant-to-an-eneo-space) **with an assistant targeted**, Ladan writes the steering prompt straight into that assistant's system prompt, in a Ladan-fenced section that leaves any operator prompt around it intact (the same flow OpenWebUI provisioning uses). No copy-paste, no reliance on the host folding in `instructions`.
- **Copy-paste.** Each **paired** connection on Ladan ▸ Integrations ▸ Eneo shows the same generated prompt with a copy button (it's also on the grant's detail page). Paste it into the Eneo assistant's system prompt. It is regenerated from what that pairing exposes, so re-copy it after you change which servers are paired.

The prompt is English (an LLM instruction, like tool descriptions). It tells the model to answer in the user's language, so Swedish end-users still get Swedish answers. `Source:` [`src/lib/mcp/steering-prompt.ts`](../src/lib/mcp/steering-prompt.ts), [`docs/consuming-servers.md`](./consuming-servers.md).

## What pairing does

Per selected Ladan server, Ladan drives Eneo's four-call registration flow:

1. `POST /api/v1/mcp-servers/`: register the remote MCP server (`http_url` = `{PUBLIC_BASE_URL}/mcp/{slug}`, `http_auth_type: "bearer"`).
2. `POST /api/v1/mcp-servers/settings/{id}/`: enable it for the tenant and store the credential (`env_vars.token` = Ladan's callback key).
3. `POST /api/v1/mcp-servers/{id}/tools/sync/`: Eneo fetches the server's `tools/list`.
4. `POST /api/v1/mcp-servers/{id}/tools/review/approve-all/`: approve the synced tools (mandatory, tools are inert until approved).

**File tools on paired servers.** A server that carries session-scoped file-workbench tools (`ingest_urls`, `qa`, `query_table`, …) registers and syncs fine, but those tools fail when called from Eneo: the client must stage files or hand over file URLs, which a released Eneo cannot do (limitations 1 and 2 below). The pair dialog marks such servers with an **Experimental file tools** warning. Their other tools work normally.

**Credential model.** The bearer Eneo presents to Ladan is a Ladan grant minted with `surfaces: ["mcp"]` and a **collection ceiling derived from the exposed endpoints' collections at pair time** (`derivePairingScope`). Exposing the Management endpoint additionally puts the explicit-only `management` capability on the grant. The ceiling is a snapshot, re-derived on every re-pair: a collection added to an embedding model after pairing is unreachable until you re-pair. Ladan never stores api_key cleartext (only a hash), and Eneo never hands a stored credential back, so **a re-pair re-mints the callback key** and re-pushes it to every registered server, revoking the prior key first. **Unpair** deletes the registered Eneo servers and revokes the key.

**Resetting for tests (dev only).** `bun run eneo:clean` previews, `bun run eneo:clean --yes` tears down every stored connection (deletes the Ladan-registered Eneo servers, revokes the callback key, clears pairing state) so you exercise pairing from a clean slate. Remote calls are time-bounded, so an unreachable Eneo still clears the local state. `Source:` [`scripts/clean-eneo.ts`](../scripts/clean-eneo.ts).

`Source:` [`src/lib/eneo/pairing.ts`](../src/lib/eneo/pairing.ts), [`src/lib/eneo/client.ts`](../src/lib/eneo/client.ts), [`src/lib/commands/eneo.ts`](../src/lib/commands/eneo.ts).

## Provision a grant to an Eneo space

Pairing is tenant-wide: it registers servers under one connection-scoped callback key and leaves you to attach them to assistants. **Provisioning a grant to a space** is the narrower, turnkey path — it takes one Ladan grant (an Access key scoped to some knowledge) and wires exactly that knowledge into one Eneo space and assistant, so a team can chat against it immediately. The grant becomes the bearer (1:1 with the target), so it cannot also back a completion endpoint or another target.

Do it from a grant's detail page (Ladan ▸ Access ▸ the grant ▸ **Provision**) or inline at the end of the goal funnel / new-space wizard. Pick the **Eneo** integration, then:

- **Space** — an existing space, or a new one by name.
- **Assistant** — an existing assistant in that space, a new one by name, or none (enable the tools at the space level only).

What Ladan does, per MCP endpoint the grant reaches:

1. **Register at Eneo's root** (`POST /api/v1/mcp-servers/` + settings + tools sync + approve-all) carrying the grant's own rotated bearer. This is the shared registration step pairing also uses (`src/lib/eneo/server-registration.ts`).
2. **Enable on the space** (`PATCH /api/v1/spaces/{id}/`, `mcp_servers` unioned with whatever the space already has).
3. **Enable on the assistant** (`POST /api/v1/assistants/{id}/`, `mcp_servers` + `mcp_tools` unioned), when an assistant is targeted. The same call also **pushes the per-grant steering prompt** into the assistant's system prompt, inside a Ladan-fenced section (`===== LADAN KNOWLEDGE TOOLS … =====`) so any operator-authored prompt around it is preserved. This is the same shared marker-upsert flow OpenWebUI provisioning uses — re-provisioning refreshes only that section. So with an assistant targeted, [steering](#steering-the-assistant) is automatic; the copy-paste is the fallback for the space-only case.

The grant's token is **rotated** to obtain the bearer (Ladan never stores grant cleartext). **Unprovision** removes Ladan's servers + tools from the assistant and space, strips the fenced steering section from the assistant's prompt, deletes the registered Eneo MCP servers, and rotates the grant again — leaving the grant active and re-provisionable. Spaces and assistants Ladan created are left in place (they may hold operator customizations).

> **Provisioning needs a user-owned Eneo key.** Eneo's `require_user_for_creation` gate blocks _service_ keys from creating resources. Even attaching to an **existing** space + assistant still registers the grant's MCP endpoints at Eneo's tenant root first (`POST /mcp-servers/`), and that registration is a _create_ — so any first provisioning needs a user-owned tenant-admin key, the same as pairing. Creating a new space/assistant likewise needs it (the created resource is owned by that user). A service-owned key only suffices when every MCP server, space, and assistant already exists (re-provisioning). See [Eneo API key permission levels](#eneo-api-key-permission-levels).
>
> **Today's flow is admin-rooted.** Every MCP server must be registered at the tenant root before it can be enabled on a space. Eneo's roadmap is to let MCP servers be added directly to a space; when that lands, only `server-registration.ts` changes — the rest of the choreography is unaffected.

This is also available as management MCP ops (`provision_grant_to_target` with `type: "eneo"`, `unprovision_grant_from_target`, `list_provisionable_spaces`, `list_provisionable_assistants`), so an agent can drive it. `Source:` [`src/lib/eneo/provision-grant.ts`](../src/lib/eneo/provision-grant.ts), [`src/lib/commands/provisioning.ts`](../src/lib/commands/provisioning.ts).

## Managing Ladan data from Eneo

Two paths let an Eneo assistant add and manage knowledge in Ladan. Both are delivered by exposing the **Management** (control-plane) server during pairing.

### Control plane

Selecting the Management server gives the Eneo assistant Ladan's operator tools: create collections, add crawl/feed sources, link sources, trigger runs, and more. Exposing it puts the explicit-only `management` capability on the pairing's callback grant, so the assistant carries admin authority over the management commands (selecting it is itself an admin act), and every call is audit-logged with the api_key as actor. `Source:` [`src/lib/auth/authz-context.ts`](../src/lib/auth/authz-context.ts), [`src/lib/mcp/tools/management/registry.ts`](../src/lib/mcp/tools/management/registry.ts).

### Capturing a document from chat

`capture_document(collectionSlug, title, text)` saves a document's text into a collection in one call. It ensures a dedicated "Captured documents" push source and upserts the document (content-addressed, so re-capturing identical text is idempotent). It is the realistic file-drop ingest path: when an Eneo user attaches a file and asks to add it to the knowledge base, the assistant passes the text it sees.

**Why text, not the original file:** Eneo inlines a file's _extracted text_ into the model context but never exposes a file id for the model to pass to a tool, and forwards no file reference to the remote MCP server. So a remote tool only receives the text the model relays, not the original bytes. Full-fidelity ingest is an [Eneo-side gap](#eneo-side-limitations). `Source:` [`captureDocumentCommand` in `src/lib/commands/sources.ts`](../src/lib/commands/sources.ts), [`captureDocumentToCollection` in `src/lib/data-sources/documents.ts`](../src/lib/data-sources/documents.ts).

## Eneo-side limitations

Best-practice integration capabilities Eneo lacks today. Each would let Ladan drop a workaround. Track them upstream in the Eneo repo.

1. **File reference exposed to MCP tools.** Eneo inlines a file's extracted text into the prompt and never surfaces a `file_id` to the model or forwards file context to the remote server. Exposing a file reference (or proxying attached `file_id`s) would unblock **original-byte** ingest into Ladan (PDF/DOCX/CSV fidelity) instead of LLM-relayed text. _Workaround: `capture_document` (text only)._
2. **First-class file-upload / ingest path.** Eneo leans on Ladan for durable document ingest. A native upload/ingest surface would make the data-management story symmetric.
3. **Programmatic API-key creation.** `POST /api/v1/api-keys` is session-only, so Ladan can't self-provision the connection credential. _Workaround: operator pastes a service key created in Eneo._
4. **Webhooks / event subscriptions.** No generic event mechanism (only a SharePoint-specific webhook), so Ladan cannot react to "file uploaded" / "message sent". That reaction is required for any future Eneo-to-Ladan knowledge mirroring.
5. **Forward user/tenant identity headers to remote MCP servers.** Eneo [PR #464](https://github.com/eneo-ai/eneo/pull/464) adds this: per-server `forward_identity` sends `X-Eneo-User-*`, `X-Eneo-Role` (comma-separated), and `X-Eneo-Tenant-*`. Ladan already consumes them via the `eneo` header profile for per-user access and audit (see [End-user auth](end-user-auth.md)), and pairing sets `forward_identity` on every registered server. Identity headers only, no token passthrough, so the Ladan assurance tier is `asserted`. Pending an Eneo release that ships the PR.

## Pulling knowledge from Eneo (design note)

Three candidate integration points exist for getting Eneo-held knowledge into Ladan. None of the code ships today. This section records the comparison.

1. **External knowledge provider (Eneo-driven).** Eneo's proposed external-knowledge-server concept, where Eneo creates a collection per source and adds documents through `ingest_documents`. Requires the unreleased Eneo provider concept; Ladan would need to rebuild the provisioning endpoints it once carried for this.
2. **Pull from Eneo (Ladan-driven).** A Ladan source type that polls Eneo's existing read APIs: `/api/v1/files/` plus `/api/v1/files/{id}/signed-url/` for original bytes, and `/api/v1/info-blobs/` (also listable per group and per space) for extracted text. These endpoints exist in released Eneo, and the stored connection's service key already authenticates them. Eneo stays the system of record and the operator curates knowledge in Eneo spaces. The gap: Eneo has no webhooks (limitation 4), so this polls on an interval.
3. **Push into Ladan (Eneo-driven).** Eneo pushes documents into Ladan's generic [push ingestion API](./push-ingestion.md). The Ladan surface exists today, but the pusher is Eneo-side work.

Option 2 is the only one that works against a released Eneo with no Eneo-side changes.

`Source:` [`src/lib/eneo/client.ts`](../src/lib/eneo/client.ts), [`docs/push-ingestion.md`](./push-ingestion.md).

## Not yet supported

- **Eneo-to-Ladan knowledge mirroring** (syncing Eneo's own collections/files into Ladan). See [Pulling knowledge from Eneo](#pulling-knowledge-from-eneo-design-note) for the candidate designs. Event-driven sync depends on Eneo webhooks (gap 4), polling does not.
