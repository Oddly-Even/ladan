# Add Ladan to Eneo (native MCP pairing)

[Eneo](https://github.com/sundsvallai/eneo) (the Sundsvall/Intric municipal AI platform) registers external **MCP servers over Streamable HTTP** natively — exactly the protocol Ladan serves at `/mcp/{slug}`. So unlike the [OpenWebUI integration](./openwebui.md) (which needs Ladan's OpenAPI projection and a Python file-bridge), an Eneo integration registers Ladan's MCP endpoints directly. No projection, no bridge.

Ladan drives the whole setup from one **Pair** action on a stored Eneo connection: it mints a scoped callback API key, registers each chosen Ladan MCP server in Eneo, pushes the key as the server's bearer credential, and syncs + approves the server's tools.

This integration is a self-contained module (`src/lib/eneo/**`) with its own admin surface at **Ladan ▸ Integrations ▸ Eneo**. Eneo is one consumer of Ladan's standard MCP surface — there is no Eneo-specific code in Ladan's core MCP/auth paths.

## Prerequisites

1. **A Ladan MCP server to expose.** Create one from a template under `/mcp-servers` (e.g. the `knowledge` template bound to a Collection). `oauth`-mode servers can't be exposed — Eneo authenticates with a static bearer.
2. **An Eneo service API key.** In Eneo, create an **admin service key** (`X-API-Key`, `key_type=sk_`, `permission=ADMIN`, `scope_type=tenant`). Ladan uses it to call Eneo's `/api/v1` admin API on your behalf.

   > Eneo blocks API-key creation over its API (`POST /api/v1/api-keys` requires an interactive session), so Ladan cannot self-provision this key — you create it in Eneo's UI and paste it into Ladan. See [Eneo-side limitations](#eneo-side-limitations).

3. **Reachability.** Eneo's backend must be able to reach Ladan's `PUBLIC_BASE_URL` to sync tools.

## Setup

1. **Add the connection.** Ladan ▸ Integrations ▸ Eneo ▸ **New connection**. Enter a label, Eneo's base URL, and the service key. The key is AES-GCM encrypted at rest; only its last 4 characters are shown afterwards.
2. **Pair.** On the connection, click **Pair** and select the MCP servers to register in Eneo. Each gets an editable **Name in Eneo** (defaults to `Ladan · {server name}`; blank keeps the default). Include the **Management** (control-plane) server to manage Ladan data from inside Eneo (see below). Submit. **Manage** (on a paired connection) reopens this dialog to change the selection, rename servers, and re-push their settings.
3. **Attach in Eneo.** Pairing registers + approves the servers but does not wire them into assistants. In Eneo, open the assistant you want and attach the registered MCP server(s) and their tools.
4. **Steer the assistant** (recommended). Paste the steering prompt into the assistant — see below.
5. Ask the assistant a question that needs the knowledge — Eneo calls Ladan's `search_knowledge` (and any other exposed tools) and grounds its answer.

## Steering the assistant

A capable model left to itself answers org-specific questions from its training data and never calls a tool — exactly wrong for a grounded assistant. To fix that, the assistant needs one instruction: **use the tools, don't answer from memory.** Ladan gives you this two ways:

- **Automatic (MCP `instructions`).** Every Ladan server returns a per-grant **steering prompt** in the MCP `initialize` response, built from exactly the tools that pairing exposes (files, ask_user, gateway discovery, …). A host that folds `instructions` into its system prompt picks this up with no extra step. Whether Eneo surfaces `instructions` to its model is an Eneo-side behaviour — confirm it on your instance; if it doesn't, use the copy-paste below.
- **Copy-paste.** Each **paired** connection on Ladan ▸ Integrations ▸ Eneo shows the same generated prompt with a copy button (it's also on the grant's detail page). Paste it into the Eneo assistant's system prompt. It is regenerated from what that pairing exposes, so re-copy it after you change which servers are paired.

The prompt is English (an LLM instruction, like tool descriptions); it tells the model to answer in the user's language, so Swedish end-users still get Swedish answers. `Source:` [`src/lib/mcp/steering-prompt.ts`](../src/lib/mcp/steering-prompt.ts), [`docs/consuming-servers.md`](./consuming-servers.md).

## What pairing does

Per selected Ladan server, Ladan drives Eneo's four-call registration flow:

1. `POST /api/v1/mcp-servers/` — register the remote MCP server (`http_url` = `{PUBLIC_BASE_URL}/mcp/{slug}`, `http_auth_type: "bearer"`).
2. `POST /api/v1/mcp-servers/settings/{id}/` — enable it for the tenant and store the credential (`env_vars.token` = Ladan's callback key).
3. `POST /api/v1/mcp-servers/{id}/tools/sync/` — Eneo fetches the server's `tools/list`.
4. `POST /api/v1/mcp-servers/{id}/tools/review/approve-all/` — approve the synced tools (mandatory; tools are inert until approved).

**Credential model.** The bearer Eneo presents to Ladan is a restricted Ladan `api_key` scoped to exactly the exposed servers. Ladan never stores api_key cleartext (only a hash), and Eneo never hands a stored credential back — so **a re-pair re-mints the callback key** and re-pushes it to every registered server, revoking the prior key first. **Unpair** deletes the registered Eneo servers and revokes the key.

`Source:` [`src/lib/eneo/pairing.ts`](../src/lib/eneo/pairing.ts), [`src/lib/eneo/client.ts`](../src/lib/eneo/client.ts), [`src/lib/commands/eneo.ts`](../src/lib/commands/eneo.ts).

## Managing Ladan data from Eneo

Two paths let an Eneo assistant add and manage knowledge in Ladan — both delivered by exposing the **Management** (control-plane) server during pairing.

### Control plane

Selecting the Management server gives the Eneo assistant Ladan's operator tools: create collections, add crawl/feed sources, link sources, trigger runs, and more. An api-key caller is granted admin authority over the management commands (granting a key access to the management server is itself an admin act), and every call is audit-logged with the api_key as actor. `Source:` [`src/lib/auth/authz-context.ts`](../src/lib/auth/authz-context.ts), [`src/lib/mcp/tools/management/registry.ts`](../src/lib/mcp/tools/management/registry.ts).

### Capturing a document from chat

`capture_document(collectionSlug, title, text)` saves a document's text into a collection in one call — ensuring a dedicated "Captured documents" push source and upserting the document (content-addressed, so re-capturing identical text is idempotent). It's the realistic file-drop→ingest path: when an Eneo user attaches a file and asks to add it to the knowledge base, the assistant passes the text it can see.

**Why text, not the original file:** Eneo inlines a file's _extracted text_ into the model context but never exposes a file id the model could pass to a tool, and forwards no file reference to the remote MCP server. So a remote tool can only receive the text the model relays — not the original bytes. Full-fidelity ingest is an [Eneo-side gap](#eneo-side-limitations). `Source:` [`captureDocumentCommand` in `src/lib/commands/sources.ts`](../src/lib/commands/sources.ts), [`captureDocumentToCollection` in `src/lib/data-sources/documents.ts`](../src/lib/data-sources/documents.ts).

## Eneo-side limitations

Best-practice integration capabilities Eneo lacks today. Each would let Ladan drop a workaround; track them upstream in the Eneo repo.

1. **File reference exposed to MCP tools.** Eneo inlines a file's extracted text into the prompt and never surfaces a `file_id` to the model or forwards file context to the remote server. Exposing a file reference (or proxying attached `file_id`s) would unblock **original-byte** ingest into Ladan (PDF/DOCX/CSV fidelity) instead of LLM-relayed text. _Workaround: `capture_document` (text only)._
2. **First-class file-upload / ingest path.** Eneo leans on Ladan for durable document ingest; a native upload→ingest surface would make the data-management story symmetric.
3. **Programmatic API-key creation.** `POST /api/v1/api-keys` is session-only, so Ladan can't self-provision the connection credential. _Workaround: operator pastes a service key created in Eneo._
4. **Webhooks / event subscriptions.** No generic event mechanism (only a SharePoint-specific webhook), so Ladan can't react to "file uploaded" / "message sent" — required for any future Eneo→Ladan knowledge mirroring.
5. **Forward user/tenant identity headers to remote MCP servers** (OpenWebUI has `ENABLE_FORWARD_USER_INFO_HEADERS`). Needed for per-user scoping/audit and session continuity on Ladan's side.

## Not yet supported

- **Auto-provisioning an Eneo assistant.** Pairing registers servers; you attach them to assistants in Eneo yourself.
- **Eneo → Ladan knowledge mirroring** (syncing Eneo's own collections/files into Ladan) — depends on Eneo webhooks (gap 4).
