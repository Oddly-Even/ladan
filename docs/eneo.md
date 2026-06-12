# Add Ladan to Eneo (native MCP pairing)

[Eneo](https://github.com/sundsvallai/eneo) (the Sundsvall/Intric municipal AI platform) registers external **MCP servers over Streamable HTTP** natively, exactly the protocol Ladan serves at `/mcp/{slug}`. Unlike the [OpenWebUI integration](./openwebui.md) (which needs Ladan's OpenAPI projection and a Python file-bridge), an Eneo integration registers Ladan's MCP endpoints directly. No projection, no bridge.

Ladan drives the whole setup from one **Pair** action on a stored Eneo connection: it mints a scoped callback API key, registers each chosen Ladan MCP server in Eneo, pushes the key as the server's bearer credential, and syncs + approves the server's tools.

This integration is a self-contained module (`src/lib/eneo/**`) with its own admin surface at **Ladan ▸ Integrations ▸ Eneo**. Eneo is one consumer of Ladan's standard MCP surface. There is no Eneo-specific code in Ladan's core MCP/auth paths.

> **Two directions.** This document covers two independent integrations on the same admin page:
>
> 1. **[Use Ladan as an external knowledge provider](#use-ladan-as-an-external-knowledge-provider)**: _Eneo_ is the MCP client. An Eneo operator points Eneo at Ladan once (a URL + a key). Eneo then provisions a collection per knowledge source on demand. Eneo-driven, needs no stored Eneo connection.
> 2. **[Add Ladan's MCP servers to Eneo (pairing)](#prerequisites)**: _Ladan_ drives the setup, registering pre-existing Ladan MCP servers inside Eneo from a stored connection. The rest of this document.

## Compatibility with released Eneo

Parts of this integration target Eneo capabilities that exist only on unreleased Eneo branches. The matrix below states what runs against a released Eneo today. The same matrix is shown on Ladan ▸ Integrations ▸ Eneo, and the unreleased-dependent surfaces carry an **Experimental** label in the UI.

| Surface                                         | Status       | Needs                                                                                     |
| ----------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------- |
| Pairing (register Ladan servers in Eneo)        | Works today  | Eneo's `/api/v1/mcp-servers` admin API (released)                                         |
| Knowledge tools over paired servers             | Works today  | Plain `tools/call` (released)                                                             |
| Steering prompt                                 | Works today  | Copy-paste always works. The MCP `instructions` route depends on the Eneo host.           |
| Identity forwarding (per-user access)           | Experimental | Eneo [PR #464](https://github.com/eneo-ai/eneo/pull/464) (`forward_identity`), unreleased |
| External knowledge provider                     | Experimental | The Eneo-side provider concept and `EXTERNAL_KNOWLEDGE_PROVIDER_*` env vars, unreleased   |
| File workbench from Eneo                        | Experimental | Eneo staging files or handing file URLs to tools, unreleased                              |
| File ingest from Eneo chat (`ingest_documents`) | Experimental | Eneo handing signed file URLs to the model, unreleased                                    |

Pairing sends `forward_identity: true` for every registered server. A released Eneo ignores the unknown field, which is harmless. The flag becomes active once Eneo ships PR #464.

`Source:` [`src/lib/eneo/compatibility.ts`](../src/lib/eneo/compatibility.ts).

## Use Ladan as an external knowledge provider

> **Experimental.** No released Eneo version ships the external knowledge provider concept or reads the `EXTERNAL_KNOWLEDGE_PROVIDER_*` env vars. Ladan's side is complete and testable with `curl` against the provisioning contract below.

Eneo's proposed **external knowledge server** concept lets an Eneo operator back a knowledge source with Ladan. Here **Eneo is the MCP client and Ladan is the server**: Eneo calls Ladan to create a collection when an operator adds a source, and registers the per-collection MCP endpoint Ladan returns. No stored Eneo connection is involved. The configuration lives entirely on Eneo's side.

### Setup

1. **Generate a provisioning key.** Ladan ▸ Integrations ▸ Eneo ▸ _Use Ladan as an external knowledge provider_ ▸ **Generate key**. The key is shown **once**. Copy it immediately. It is a Ladan grant with `surfaces: ["provisioning"]`, an exclusive surface: it reaches the collection-provisioning routes and nothing else (it cannot call `/mcp/{slug}`). Rotate or revoke it from the same card.
2. **Configure Eneo.** Set both env vars in Eneo's environment (both are required or the feature is inert):

   ```sh
   EXTERNAL_KNOWLEDGE_PROVIDER_URL=<Ladan PUBLIC_BASE_URL>      # shown on the card
   EXTERNAL_KNOWLEDGE_PROVIDER_API_KEY=<the generated key>
   ```

3. **Add a knowledge source in Eneo** backed by Ladan. Eneo creates a collection in Ladan and registers the returned MCP endpoint as a source. No manual step in Ladan.

### Provisioning contract

Both routes authenticate with `Authorization: Bearer <provisioning-key>`.

- **`POST /api/collections`** `{"name": "<name>"}` → **201** with the collection id, slug, and a live MCP block:

  ```json
  {
    "id": "…",
    "slug": "…",
    "name": "…",
    "mcp": { "endpoint": "<PUBLIC_BASE_URL>/mcp/<slug>", "token": "<per-collection bearer>" }
  }
  ```

  The slug is derived from `name` when not supplied. The endpoint is the collection's **paired knowledge endpoint** (scoped to exactly this collection) and is live the instant it is returned (an `initialize` + `tools/list` handshake succeeds and exposes `search_knowledge`).

  Optional fields organize the minted grant in Ladan's `/api-keys` list (one grant is minted per provisioned collection, so a busy Eneo deployment produces many):
  - `group` (string): the grant's grouping bucket, typically the Eneo **assistant/space** the source belongs to. Grants sharing a `group` collapse under one header in the list.
  - `tags` (string[]): freeform tag labels used as filter facets (e.g. `["excel", "sales"]`).
  - `origin` (string): the navigation origin recorded on the grant. Defaults to `external-knowledge`. Pass `eneo` to bucket these alongside Eneo's other grants.

  ```json
  {
    "name": "Sales 2024 (Excel)",
    "group": "Sales 2024 assistant",
    "tags": ["excel", "sales"],
    "origin": "eneo"
  }
  ```

- **`GET /api/collections/{slug}/mcp`** → the same MCP block. A recovery fallback for when the create response wasn't captured. It **rotates** the per-collection token (cleartext is never stored), so any previously issued token for that collection stops working.

- **`PATCH /api/collections/{slug}/mcp`** `{"group": "<bucket>" | null, "tags": ["…"]}` → **200**. Re-group or re-tag an already-provisioned collection's grant **without** re-minting its token (the bearer can otherwise only set grouping at create time). Pass `group: null` to move the grant to Ungrouped; omit a field to leave it unchanged. **404** when the slug is unknown. Audited as `collection.regroup`.

**Per-collection isolation.** The endpoint is shared across the model's collections, but the `token` is a dedicated grant (`surfaces: ["mcp"]`) whose collection ceiling is exactly the provisioned collection. Retrieval is clamped to that collection at request build time, so one source's token can never read another's. The grant is an ordinary, Access-page-visible row, and its id is recorded on `collection.provisioned_grant_id` so the GET fallback can rotate + re-issue the token. `Source:` [`src/lib/providers/external-knowledge.ts`](../src/lib/providers/external-knowledge.ts), [`src/lib/auth/provisioning.ts`](../src/lib/auth/provisioning.ts).

### File ingest

To add operator-attached **files** to a collection, Ladan exposes a normal MCP tool. **No Eneo-side byte push, no custom ingest endpoint.** The provisioned per-collection endpoint includes `ingest_documents(urls)`. The per-collection token grants the `knowledge` + `ingest` capabilities. The flow:

> **Experimental.** Step 1 is the unreleased Eneo-side capability: a released Eneo does not hand signed file URLs to the model. See the [compatibility matrix](#compatibility-with-released-eneo).

1. A user attaches files in Eneo chat. Eneo uploads them to its object storage and surfaces a **signed download URL** per file to the model.
2. The model calls Ladan's `ingest_documents` with those URLs.
3. Ladan **fetches the bytes itself** (SSRF-guarded), stores each as a collection-scoped file, and indexes it, so it becomes searchable via `search_knowledge`. Bytes never travel over MCP. Only URLs do.

This is the conformant split: ingest is the knowledge provider's MCP tool, not an Eneo capability. `Source:` [`src/lib/mcp/tools/ingest-documents.ts`](../src/lib/mcp/tools/ingest-documents.ts).

> **Object storage is required for file ingest.** Signed download URLs only exist for files whose originals live in Eneo's object storage. Without it Eneo keeps only extracted _text_, for which the text-only [`capture_document`](#capturing-a-document-from-chat) (Management server) remains the fallback. `ingest_documents` ≠ the ephemeral file-workbench `ingest_urls` (session-scoped qa/summarize). It adds documents to the knowledge base permanently.

---

## Add Ladan's MCP servers to Eneo (pairing)

The rest of this document covers the reverse direction: Ladan registering its own MCP servers inside Eneo from a stored connection.

## Prerequisites

1. **A Ladan MCP server to expose.** Create one from a template under `/mcp-servers` (e.g. the `knowledge` template bound to a Collection). Eneo authenticates with a static bearer, so `oauth`-mode servers cannot be exposed.
2. **An Eneo service API key.** In Eneo, create an **admin service key** (`X-API-Key`, `key_type=sk_`, `permission=ADMIN`, `scope_type=tenant`). Ladan uses it to call Eneo's `/api/v1` admin API on your behalf.

   > Eneo blocks API-key creation over its API (`POST /api/v1/api-keys` requires an interactive session), so Ladan cannot self-provision this key. You create it in Eneo's UI and paste it into Ladan. See [Eneo-side limitations](#eneo-side-limitations).

3. **Reachability.** Eneo's backend must be able to reach Ladan's `PUBLIC_BASE_URL` to sync tools.

## Setup

1. **Add the connection.** Ladan ▸ Integrations ▸ Eneo ▸ **New connection**. Enter a label, Eneo's base URL, and the service key. The key is AES-GCM encrypted at rest. Only its last 4 characters are shown afterwards.
2. **Pair.** On the connection, click **Pair** and select the MCP servers to register in Eneo. Each gets an editable **Name in Eneo** (defaults to `Ladan · {server name}`, blank keeps the default). Include the **Management** (control-plane) server to manage Ladan data from inside Eneo (see below). Submit. **Manage** (on a paired connection) reopens this dialog to change the selection, rename servers, and re-push their settings.

   > Everything in this flow is also available as management MCP ops (`list_eneo_connections`, `create_eneo_connection`, `pair_eneo_connection`, `mint_eneo_provisioning_key`, …), so an agent — including the in-app assistant chat — can set up or tear down an Eneo integration. See [Management MCP server](management-mcp.md).

3. **Attach in Eneo.** Pairing registers + approves the servers but does not wire them into assistants. In Eneo, open the assistant you want and attach the registered MCP server(s) and their tools.
4. **Steer the assistant** (recommended). Paste the steering prompt into the assistant (see below).
5. Ask the assistant a question that needs the knowledge. Eneo calls Ladan's `search_knowledge` (and any other exposed tools) and grounds its answer.

## Steering the assistant

A capable model left to itself answers org-specific questions from its training data and never calls a tool, exactly wrong for a grounded assistant. To fix that, the assistant needs one instruction: **use the tools, don't answer from memory.** Ladan gives you this two ways:

- **Automatic (MCP `instructions`).** Every Ladan server returns a per-grant **steering prompt** in the MCP `initialize` response, built from exactly the tools that pairing exposes (files, ask_user, discovery, …). A host that folds `instructions` into its system prompt picks this up with no extra step. Whether Eneo surfaces `instructions` to its model is an Eneo-side behaviour. Confirm it on your instance. If it doesn't, use the copy-paste below.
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

1. **External knowledge provider (Eneo-driven).** The provisioning contract above. Eneo decides when a source is backed by Ladan and adds documents through `ingest_documents`. Requires the unreleased Eneo provider concept.
2. **Pull from Eneo (Ladan-driven).** A Ladan source type that polls Eneo's existing read APIs: `/api/v1/files/` plus `/api/v1/files/{id}/signed-url/` for original bytes, and `/api/v1/info-blobs/` (also listable per group and per space) for extracted text. These endpoints exist in released Eneo, and the stored connection's service key already authenticates them. Eneo stays the system of record and the operator curates knowledge in Eneo spaces. The gap: Eneo has no webhooks (limitation 4), so this polls on an interval.
3. **Push into Ladan (Eneo-driven).** Eneo pushes documents into Ladan's generic [push ingestion API](./push-ingestion.md). The Ladan surface exists today, but the pusher is Eneo-side work.

Option 2 is the only one that works against a released Eneo with no Eneo-side changes.

`Source:` [`src/lib/eneo/client.ts`](../src/lib/eneo/client.ts), [`docs/push-ingestion.md`](./push-ingestion.md).

## Not yet supported

- **Auto-provisioning an Eneo assistant.** Pairing registers servers. You attach them to assistants in Eneo yourself.
- **Eneo-to-Ladan knowledge mirroring** (syncing Eneo's own collections/files into Ladan). See [Pulling knowledge from Eneo](#pulling-knowledge-from-eneo-design-note) for the candidate designs. Event-driven sync depends on Eneo webhooks (gap 4), polling does not.
