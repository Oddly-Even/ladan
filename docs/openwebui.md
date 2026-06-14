# Add Ladan to OpenWebUI (OpenAPI tool server)

[OpenWebUI](https://openwebui.com) lets any user add an **OpenAPI tool server** by URL, no admin role required (unlike its native MCP integration, which is admin-gated). Ladan projects every `api_key` / `none` MCP server as an OpenAPI tool server, so a Ladan knowledge endpoint drops straight into OpenWebUI as a set of tools.

This is the same server you manage under `/mcp-servers`, exposed over a second protocol. For the full model (which tools project, the curated subset, and the security implications) see [MCP servers → OpenAPI tool-server projection](./mcp-servers.md#openapi-tool-server-projection).

> **How OpenWebUI calls tool servers (verified, v0.9.6):** a _user-configured_ OpenAPI tool server is called **from the browser** (not the OpenWebUI backend). The browser sends `Authorization: Bearer <your key>`, `Content-Type: application/json`, and an automatic per-chat `X-Session-Id` header. Two consequences: your Ladan host must be reachable from the user's browser, and Ladan's CORS allow-lists `X-Session-Id` (it does). The `X-Session-Id` is what makes file-workbench work (see below).

## Setup

1. **Have an `api_key` (or `none`) MCP server.** Create one from a template under `/mcp-servers` (e.g. the `knowledge` template bound to a Collection). `oauth`-mode servers are not projectable.
2. **Mint an API key.** Under `/api-keys`, create a grant whose surfaces include `mcp`, optionally narrowed to the collections the tools should reach. Copy the cleartext. It is shown once.
3. **Copy the OpenAPI URL.** On the server's detail page, the **Connect** panel shows both the MCP endpoint and the **OpenAPI tool-server URL**:

   ```
   https://<your-ladan-host>/mcp/<slug>/openapi.json
   ```

4. **Add it in OpenWebUI.** Settings → Tools → add an OpenAPI tool server. Paste the URL, and paste the API key from step 2 as the bearer token / API key. (`none`-auth servers need no token.)
5. OpenWebUI fetches the spec and registers one tool per `POST /tools/{name}` operation (e.g. `search_knowledge`). Ask a question in chat that needs the knowledge. The model calls the tool and the grounded results come back as the tool response.

## What carries over and what doesn't

- **Projected:** stateless request/response tools: `search_knowledge`, `grounding`, `browse_documents`, `get_document`, recent-changes, e-services, feeds. Each tool's arguments match the MCP wire; the response is the tool's text flattened to `text/markdown` (the readable `text` and `resource` snippets), without the wire's `structuredContent` / `_meta` channels. OpenWebUI feeds the whole body back to the model and shows it raw, so the bare Markdown keeps that context clean. Source attribution stays inline in each `resource` snippet's text (OpenWebUI does not render citations from OpenAPI tool servers).
- **Projected with a session (api_key servers only):** file-workbench: `ingest_urls`, `qa`, `summarize`, `list_files`, `delete_file`, table tools. They share a per-chat store keyed on `X-Session-Id` (see "Working with files").
- **Not projected (MCP-only):** `ask_user` (OpenWebUI supports interactive prompts only for native Python tools), `deep_retrieve` / `overview` (emit progress and run long), and the management control plane. Use the native MCP endpoint (`/mcp/{slug}`) for those.
- **Progress:** OpenWebUI supports one-way tool events via `X-Open-WebUI-*` headers, but the projected tools don't emit progress, so this stays unused today.

## Working with files

File-workbench is a multi-call flow. `ingest_urls` mints a `file_id`, then `qa` / `summarize` reference it, so it needs session continuity. OpenWebUI's automatic per-chat **`X-Session-Id`** header supplies it: Ladan derives a stable session id from it (namespaced by your API key) and scopes the uploaded files to that chat. So ingest and a later question in the **same chat** share one file store. A different chat (or a different key) doesn't see those files. This works on **`api_key` servers only** (Ladan needs an accountable identity to namespace + meter uploads). `none` servers project stateless tools only.

**Getting a file in: use a URL.** OpenWebUI does **not** hand an attached chat file to an OpenAPI tool server (the tool only receives the JSON args the model chose, and the file goes into OpenWebUI's own context, not the tool). So the model has no way to "ingest the file you dropped" directly. Instead, ingest from a URL:

1. Stage the file to Ladan: `POST /api/uploads` with your API key as the bearer (`multipart/form-data`, field `file`). It returns `{ url }`, a Ladan-hosted, short-lived URL.
2. Have the model call `ingest_urls` with that URL. `ingest_urls` reads the bytes server-side and returns a `file_id`.
3. Ask about it with `qa` / `summarize` in the same chat.

**Smoother "drop a file in chat" UX (the bridge).** A native OpenWebUI **tool** _does_ get the attached file (via OpenWebUI's `__files__`), so it surfaces a URL the model hands to `ingest_urls`. The bridge ships at [`integrations/openwebui/`](../integrations/openwebui/README.md): **import** `ladan_file_bridge.owui-tool.json` (Workspace ▸ Tools ▸ Import) or paste `ladan_file_bridge.py` (Workspace ▸ Tools ▸ + New Tool), then set its Valves and bind it alongside the Ladan OpenAPI tool server. The bridge supports two modes (its `mode` valve):

- **Pull (preferred).** The bridge returns OpenWebUI's official content URL, `{owui}/api/v1/files/{id}/content`, and Ladan fetches the **original** bytes itself: clean PDF/DOCX/CSV via OpenWebUI's stable public API, with none of the OpenWebUI-internals byte-reading the push path needs. Requires (a) Ladan to reach OpenWebUI (sibling service), and (b) a stored **OpenWebUI connection** (Ladan ▸ Integrations ▸ OpenWebUI, the same record the `openwebui-models` integration uses) so Ladan authenticates the fetch. Set the bridge's `owui_files_base_url` valve to the address Ladan reaches OpenWebUI at (e.g. `http://open-webui:8080`), matching that connection's base URL. See [Pull mode](#pull-mode-ladan-fetches-the-original-from-openwebui) below.
- **Push (fallback).** The bridge reads the file bytes itself and POSTs them to Ladan's `/api/uploads`, handing back the staging URL for `ingest_urls`. Use this when Ladan **cannot** reach OpenWebUI. The original-bytes read uses OpenWebUI internals that vary by version and falls back to OpenWebUI's extracted text.

Either way this runs on the OpenWebUI side. Ladan's MCP/OpenAPI surfaces stay unchanged.

### Required model settings for the bridge (verified, v0.9.6)

The bridge only fires if the model is configured to call tools. On the model preset (Workspace ▸ Models ▸ _your model_):

- **Function Calling = Native.** Set this in the model's **Advanced Params**, not the chat 🔧 toggle or the global gear. Those leave the model's `function_calling` unset, and OpenWebUI falls back to prompt-parsing mode, which weaker models "satisfy" by _narrating_ a fake tool call in prose instead of emitting a real one.
- **File Context = OFF** (Capabilities). When ON, OpenWebUI embeds the attached file and injects it as context (you'll see "Retrieved 1 source" in the reply). The model then answers from that injected text and skips the tools entirely, often inventing a convincing but fictional "Step 1 / Step 2" tool-call narrative. The bridge reads the original file bytes, so File Context is not needed.
- **A system prompt that names the sequence and demands autonomy**, e.g.: _"To work with an uploaded file you MUST, in order: call `stage_attached_files_to_ladan`, then `ingest_urls` with the returned URL, then `qa`. Run them without pausing to ask between steps. Never answer from injected/retrieved content."_
- **Use a strong tool-calling model.** Weak function-callers (e.g. small Gemma variants) won't reliably emit native tool calls.

**The audit log is the only proof.** A chat that _says_ it uploaded and ingested is easy to fabricate from injected RAG content. Confirm a real run in Ladan's `audit_log`: `file.upload.accept` → `file.ingest.start`/`finish` → `mcp.tool.call ingest_urls` → `mcp.tool.call qa`. If those rows aren't there, it didn't happen.

> **OpenWebUI version note (push mode).** The push path reads the original bytes via OpenWebUI internals (`Files.get_file_by_id` + `Storage.get_file`). The bridge calls `Files.get_file_by_id` and awaits the result **only if it's awaitable** (`inspect.isawaitable`), so it works whether that table-layer method is sync or async on your version. `Storage.get_file` is sync and returns a local path. If a future OpenWebUI changes that API the bridge surfaces the failure reason in its tool output and falls back to extracted text. **Pull mode sidesteps this entirely:** it never touches OpenWebUI internals. Source: [`integrations/openwebui/ladan_file_bridge.py`](../integrations/openwebui/ladan_file_bridge.py).

### Pull mode (Ladan fetches the original from OpenWebUI)

In pull mode the bridge does **not** copy bytes. It returns OpenWebUI's content URL and Ladan downloads the original file itself. This is the higher-fidelity path (no internals dance, official API) and is the default when configured.

**What to set:**

1. **A stored OpenWebUI connection** under Ladan ▸ Integrations ▸ OpenWebUI (base URL + an OpenWebUI **admin** API token). Ladan reuses this connection's credential to authenticate the `/api/v1/files/{id}/content` fetch. The token is AES-GCM encrypted at rest, resolved server-side, and **never crosses the model**. (This is the same connection record the `openwebui-models` integration uses, and one connection serves both.)
2. **The bridge's `owui_files_base_url` valve** = the address Ladan reaches OpenWebUI at, which must equal that connection's base URL (host **and** port: Ladan matches the fetched URL's host against stored connections). E.g. `http://open-webui:8080`.
3. **`URL_INGEST_ALLOW_PRIVATE_IPS=true`** on Ladan when OpenWebUI is an in-cluster sibling on a private address (the SSRF guard otherwise blocks private IPs). Alternatively add the host to `URL_INGEST_ALLOWLIST`.

**How it routes:** when `ingest_urls` receives a URL whose host matches a stored OpenWebUI connection, Ladan attaches that connection's bearer for the fetch. The bearer is dropped on any cross-origin redirect (e.g. a 302 to presigned object storage). Non-OpenWebUI URLs are fetched unauthenticated as before.

**Caveat: credential breadth.** The stored OpenWebUI admin token reads **any** user's file content via `/api/v1/files/{id}/content`. That's acceptable under Ladan's single-tenant-per-deployment model (one org, one trusted Ladan instance), but use a dedicated service account for the token and keep it admin-scoped to file reads where your OpenWebUI build allows it.

The audit trail for a pull is `ingest_urls (mcp.tool.call)` → `file.ingest.start` → `file.ingest.finish`, with the ingested file carrying **original** extraction (real page count) rather than extracted text. Source: [`src/lib/files/url-ingest.ts`](../src/lib/files/url-ingest.ts), [`src/lib/openwebui/connection.ts`](../src/lib/openwebui/connection.ts).

### Default-on in every chat (admin/global tool server)

There are two ways to register an OpenAPI tool server, and they enable differently:

- A **per-user Direct** server (each user adds it under their own **Settings ▸ Tools**) is called **browser-side** and is **armed per chat**. You re-enable it in every new chat.
- An **admin/global** server (an admin adds it once) is called **server-side** and is **available to all users across all chats**, with no per-user, per-chat arming.

For default-on, register the file-workbench server as an **admin/global** tool server:

1. **Admin Panel ▸ Settings ▸ Integrations ▸ Manage Tool Servers ▸ Add Connection (+)**. Set the URL to the server's **base** path and the bearer key. Admin/global servers are called **server-side** (from the OpenWebUI backend, not the browser), so use a backend-reachable host, e.g. `http://host.docker.internal:3001/mcp/<slug>` in a containerized dev setup, or `https://<your-ladan-host>/mcp/<slug>` in production. **Do not append `/openapi.json`.** OpenWebUI adds its `path` (default `openapi.json`) to the base, so a URL ending in `/openapi.json` becomes `.../openapi.json/openapi.json`, which 404s, so no tools register (`ingest_urls` shows up as "tool not found"). Remove any duplicate per-user **Direct** connection (your personal Settings ▸ Tools) so the server isn't registered twice. **After changing the URL, re-save the connection (or restart OpenWebUI).** OpenWebUI caches the fetched spec in-process and otherwise keeps serving the old (broken) one.
2. **Set `ENABLE_FORWARD_USER_INFO_HEADERS=true`** on OpenWebUI (env var, restart required). The server-side path never sends `X-Session-Id`. With forwarding on, OpenWebUI sends the chat id as **`X-OpenWebUI-Chat-Id`** (its `FORWARD_SESSION_INFO_HEADER_CHAT_ID` default), which Ladan accepts as the per-chat session key, so file-workbench continuity (`ingest_urls` and `qa` share one store) is preserved. Without this, server-side file tools get no session and 400. The same env var also forwards `X-OpenWebUI-User-Email`/`-Name`/`-Id`/`-Role`; a grant that opts into the `openwebui` header profile can use those to enforce per-user access and role-based collections (see [End-user auth](end-user-auth.md)).
3. **Disable OpenWebUI's builtin knowledge tools** for the model (Workspace ▸ Models ▸ _your model_ ▸ Builtin Tools ▸ uncheck **Knowledge Base**). With Native function calling, that toggle (`meta.builtinTools.knowledge`, default on) exposes builtins like `view_knowledge_file` / `search_knowledge_files` that read OpenWebUI's _own_ extracted copy of the attached file. A capable model takes that shortcut and answers without ever calling Ladan (you'll see `view_knowledge_file` instead of `ingest_urls`/`qa`, and the Ladan audit log stays empty). Disabling it forces the model down the Ladan path.
4. **Bind both tools to the model** (Workspace ▸ Models ▸ _your model_ ▸ **Tools**): check the **bridge** _and_ the **File Workbench** server. In v0.9.6 the model's Tools list includes admin/global tool servers (stored in `meta.toolIds` as `server:<n>`), so both get pinned **default-on** for the model, no per-chat arming. (The save sometimes doesn't re-render until you reload the page, but it persisted. Re-importing or deleting the bridge leaves a stale `toolIds` entry until you re-check it.) Keep the bridge bound. Even an admin tool server never receives the dropped file (`__files__`), so the bridge still does the staging step.

> **Trade-off.** The per-user **Direct** server is the quickest to add (no admin, no env var) but is re-armed per chat. The **admin/global** server is default-on for everyone and survives across chats. Both keep sessions working: via `X-Session-Id` (Direct, browser-side) and `X-OpenWebUI-Chat-Id` (global, server-side) respectively.

### Verified working setup (v0.9.6, gpt-oss-120b)

The full drop-file to answer flow, confirmed end-to-end in Ladan's `audit_log` (`file.upload.accept` → `ingest_urls` → `qa`):

| Piece                                 | Where                                      | Setting                                                                                       |
| ------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Model: function calling               | Advanced Params                            | **Native**                                                                                    |
| Model: File Context                   | Capabilities                               | **off**                                                                                       |
| Model: Builtin Tools ▸ Knowledge Base | Builtin Tools                              | **off**                                                                                       |
| Model: Tools                          | Tools                                      | **bridge + File Workbench** both checked                                                      |
| Model: System Prompt                  | Model Params                               | names the `stage → ingest_urls → qa` sequence, autonomy, "never answer from injected content" |
| File Workbench (OpenAPI tools)        | Admin ▸ Integrations ▸ Manage Tool Servers | base URL (no `/openapi.json`) + bearer key                                                    |
| Bridge (file staging)                 | Workspace ▸ Tools                          | imported, Access = Public, Valves set                                                         |
| Chat-id forwarding                    | OpenWebUI env                              | `ENABLE_FORWARD_USER_INFO_HEADERS=true`                                                       |

A strong tool-calling model matters: weak function-callers narrate fake tool calls instead of emitting them.

## Trying Ladan in isolation (scoped trial, no org-wide changes)

The setup above wires Ladan in as the org-wide knowledge handler: an admin/global tool server plus an instance-wide env var, on the shared model everyone uses. To **evaluate Ladan for one user or a small group** on a live OpenWebUI instance without touching global config or affecting anyone else, scope it instead: a **private model preset** plus **per-user Direct tool servers**. Nothing global changes, and teardown is deleting what you added.

Why this stays isolated and is simpler:

- **A private model preset** carries all the Ladan-specific settings (Native calling, File Context off, builtin Knowledge Base off, system prompt, bound tools). Set its **Access** to yourself or a trial group, and the org's existing models and users are untouched.
- **Per-user Direct tool servers** (Settings ▸ Tools, not Admin ▸ Integrations) are scoped to the individual account that adds them.
- **No `ENABLE_FORWARD_USER_INFO_HEADERS`.** Direct servers are called **browser-side**, where OpenWebUI sends `X-Session-Id` automatically, so file-workbench sessions work with **zero** instance-wide changes (that env var is only for the server-side global path).

**Who sets it up.** An **admin** runs a self-contained trial entirely within their own account (admins always have the needed permissions). To let non-admin trial users self-serve, an admin grants the trial **group** the `features.direct_tool_servers` and `workspace.tools` permissions (Admin ▸ Users ▸ Groups ▸ permissions), both default off.

**Steps (per trial user):**

1. **Mint a Ladan api_key** for the trial (`/api-keys`), scoped to the trial collections.
2. **Add the file-workbench as a Direct tool server:** Settings ▸ Tools ▸ add an OpenAPI tool server. URL = the **base** `https://<your-ladan-host>/mcp/<slug>` (browser-reachable, or `http://localhost:3001/mcp/<slug>` for local dev). Bearer = the api_key. (Same base-URL rule as the global case: don't append `/openapi.json`.)
3. **Import the bridge privately:** Workspace ▸ Tools ▸ Import `ladan_file_bridge.owui-tool.json`, set its Valves, and leave **Access = Private** (you only), not Public.
4. **Create a private model preset** "Ladan Trial": duplicate your base model, apply the [verified model settings](#verified-working-setup-v096-gpt-oss-120b) (Native, File Context off, Knowledge Base off, system prompt), bind the bridge under Tools, and set the preset's **Access** to yourself or the trial group.
5. **Use it:** pick the "Ladan Trial" model, enable the Direct file-workbench tool for the chat, drop a file. Confirm in Ladan's `audit_log` exactly as above.

**Teardown:** delete the Direct tool server, the imported bridge tool, and the private model preset. Revoke the api_key. Nothing else on the instance was changed.

> **Isolated trial vs org-wide rollout.** Trial: Direct (per-user) server + private model + `X-Session-Id`, no env var, no admin-wide change, reversible per account. Rollout: admin/global server + `ENABLE_FORWARD_USER_INFO_HEADERS` + shared model, default-on for everyone (the section above). The trial maps cleanly onto the rollout when you're ready: same tools, same model settings, you promote the Direct server to a global one and move the settings onto the shared model.

## Setup wizard (the guided path)

The quickest way to connect an instance is the **Add connection** wizard on **Ladan ▸ Integrations ▸ OpenWebUI**. It walks the whole setup in one flow instead of three separate actions:

1. **Connection**: label, base URL, and admin token, with a **Test connection** button that live-probes the instance (reachability + that the token is a valid admin key, via one admin-gated read) before you continue.
2. **Set up OpenWebUI**: pick which knowledge endpoints to expose (the pairing step) plus the optional extras (curated prompts, a banner). A **model administration** section provisions the `openwebui-models` endpoint here. It is **on by default** now that Ladan provisions models outward — uncheck it if you don't want Ladan managing this instance's models.
3. **Review**: confirm, then Finish runs create-connection, then the model-admin endpoint, then pairing, in that order.

The connection is created first, so a later step that fails (an unreachable tool server) surfaces as a warning toast and leaves a connection card you can retry from, rather than rolling everything back. The wizard is the **new-connection** path only. Ongoing changes (edit, re-pair, **Extras**, **Unpair**, add another endpoint, delete) stay on the per-connection card controls. A chatting operator drives the same underlying steps over the management MCP server: the full lifecycle is projected as ops (`create_openwebui_connection`, `test_openwebui_connection`, `pair_openwebui_connection`, `list_openwebui_base_models`, `update_openwebui_provisioning`, `unpair_openwebui_connection`, `delete_openwebui_connection`, …). See [Management MCP server](management-mcp.md).

The sections below detail each underlying action and the per-card controls, which is also what you use to reconfigure an existing connection.

## Configuring OpenWebUI model presets from chat (reverse direction)

Everything above is OpenWebUI **calling into** Ladan. The `openwebui-models` integration runs the other way: it gives a chat LLM tools that **call back into** OpenWebUI's admin model API (`/api/v1/models/...`) to read and reconfigure your workspace **model presets** mid-conversation: system prompt, parameter overrides (temperature, `num_ctx`), base-model binding. So a user says "give this model a terser system prompt" and the model applies it through tool calls.

It's an opt-in integration with its own admin surface. It does not appear in the generic template gallery.

### Step 1: mint an OpenWebUI admin API token

The model-management routes are admin-only, so the token must belong to an OpenWebUI **admin** account.

1. **Enable API keys** (instance setting, default off): Admin Panel ▸ Settings ▸ General ▸ **Enable API Keys**, then Save (env `ENABLE_API_KEY=true`). Some builds also gate routes behind `ENABLE_API_KEY_ENDPOINT_RESTRICTIONS`. Turn it off or allowlist the model endpoints.
2. **Generate the key from your account** (not the Admin Panel): avatar ▸ **Settings ▸ Account ▸ API keys ▸ Create new secret key**. Copy the `sk-…` value. It inherits the account's role, so use an admin account, ideally a dedicated service account you control.

### Step 2: store the connection in Ladan

Open **OpenWebUI** under the operator nav (`/integrations/openwebui`), **Add connection**: a label, the OpenWebUI base URL, and the admin token. The token is AES-GCM encrypted at rest (same as provider credentials), and only its last 4 chars are shown afterward.

**The base URL must be reachable from the Ladan server process** (the tools `fetch` from there, not the browser):

- OpenWebUI on the host or another container that publishes a host port, with Ladan in a container on Docker Desktop: `http://host.docker.internal:<port>`.
- OpenWebUI on the same Docker network as Ladan: the service name + its internal port, e.g. `http://open-webui:8080`.
- Verify before saving: `curl http://<base-url>/api/config` from inside the Ladan container should return `{"name":"Open WebUI",…}`.

### Step 3: create the MCP server

From the connection, click **Create endpoint** (or enable the model-administration toggle in the [setup wizard](#setup-wizard-the-guided-path)). This provisions an `api_key` MCP server bound to the connection (the `openwebui-models` template, hidden from the generic gallery) and opens its detail page.

### Step 4: add it back into OpenWebUI as a tool server

Same flow as any Ladan server (see [Setup](#setup)), with one reversal: now **OpenWebUI calls Ladan**.

1. **Mint a Ladan API key** carrying the explicit `openwebui_admin` capability (`/api-keys`). The `openwebui_op` tools are explicit-only: an unscoped grant never reaches them.
2. **Add it in OpenWebUI.** For a quick per-user trial use **Settings ▸ Tools** (a _Direct_ server, called **browser-side**, so a browser-reachable Ladan URL like `http://localhost:3001/mcp/<slug>` works). URL = the server's base `…/mcp/<slug>`, Bearer = the Ladan key. For an org-wide/global tool server (Admin ▸ Tools, called **server-side** from the OpenWebUI container) use a container-reachable Ladan URL (`http://host.docker.internal:3001/mcp/<slug>`) and set `ENABLE_FORWARD_USER_INFO_HEADERS=true`.
3. **Use Native function calling.** On the model preset: Advanced Params ▸ **Function Calling = Native**. OpenWebUI's default prompt-based mode calls these tools unreliably.
4. **In chat**, enable the tool and ask e.g. "list my OpenWebUI models", which calls `list_models`.

**Tools** (one per OpenWebUI op):

- **Models:** `list_models`, `list_base_models`, `get_model` (read), plus `update_model`, `create_model`, `toggle_model`, `delete_model` (mutating). The typical flow is **list → get → update**: the model lists presets to find the `model_id`, then updates it. `update_model` changes only the fields you pass. Ladan GETs the current preset, merges your fields, and POSTs the whole object back (OpenWebUI's update is a full replace). `list_base_models` returns ALL model types (the UI base-model pickers filter to chat-capable models; this op stays unfiltered as the admin escape hatch).
- **Prompts** (slash-command recipes): `list_prompts` (read), plus `create_prompt`, `update_prompt`, `delete_prompt` (mutating, found by `command`), plus `provision_knowledge_prompts` / `remove_knowledge_prompts` (install/remove Ladan's curated set, see [Curated knowledge prompts](#curated-knowledge-prompts)). Prompts are created public (`access_control: null`). The write/delete routes are keyed by OpenWebUI's server-assigned UUID. Ladan resolves `command` to id from the live list, so re-running an upsert is idempotent.
- **Banners:** `get_banner` (read), plus `set_knowledge_banner` / `clear_knowledge_banner` (set/remove Ladan's [announcement banner](#announcement-banner), leaving foreign banners untouched).

**Confirmation.** Mutating tools require confirmation before they run: an interactive prompt where the client supports MCP elicitation, otherwise an explicit `confirm: true` argument. Over OpenWebUI's stateless OpenAPI tool server the model gets no interactive prompt, so the tool's first response tells it to re-call with `confirm: true`. Expect a two-step call for any change.

> **Version caveat.** OpenWebUI's `/api/v1/models/...` routes are marked experimental and have shifted between versions. If a call fails, confirm the route shape on your build: set `ENV=dev` and open `/docs`, or watch the request a model's edit page fires in your browser's network tab. `Source:` [`src/mcp-templates/openwebui-models.ts`](../src/mcp-templates/openwebui-models.ts), [`src/lib/openwebui/client.ts`](../src/lib/openwebui/client.ts), [`src/lib/openwebui/ops.ts`](../src/lib/openwebui/ops.ts).

> **Security.** The connection's admin token grants global model-config rights. Anyone with a grant carrying the `openwebui_admin` capability reconfigures or deletes model presets across the whole OpenWebUI instance. Mint that capability only on a dedicated key, treat it like an admin credential, and prefer a dedicated OpenWebUI service account as the token's owner.

## One-click pairing (Ladan configures OpenWebUI for you)

Everything in [Default-on in every chat](#default-on-in-every-chat-adminglobal-tool-server) is manual: add a global tool server, mint a key, import the bridge, set its valves, flip `ENABLE_FORWARD_USER_INFO_HEADERS`. Because Ladan already stores an OpenWebUI **admin** connection (the same record the [model-preset integration](#configuring-openwebui-model-presets-from-chat-reverse-direction) uses), it does that whole OpenWebUI-side setup for you with the admin token it already holds.

**Trigger it** from **Ladan ▸ Integrations ▸ OpenWebUI**: on an existing connection, click **Pair**, tick which MCP servers to expose, and confirm. For a brand-new connection the [setup wizard](#setup-wizard-the-guided-path) folds this same step into onboarding. (An operator chatting with the management MCP server does the same via the `pair_openwebui_connection` tool: `list_openwebui_connections` + `list_mcp_servers` find the ids.)

**What pairing does**, all against the connection's admin token:

1. **Mints a callback API key** with the `mcp` surface and a **collection ceiling derived from the endpoints you picked** at pair time (`derivePairingScope`, re-derived on every re-pair, so a collection added to a model after pairing is unreachable until you re-pair). Pushing the file bridge adds the `rest` surface (the bridge's `/api/uploads` staging calls need it), and exposing the `openwebui-models` endpoint adds the explicit-only `openwebui_admin` capability. Reused on re-pair, see idempotency below.
2. **Registers each picked server as an OpenAPI tool server** in OpenWebUI (`TOOL_SERVER_CONNECTIONS`): `url = ${PUBLIC_BASE_URL}/mcp/<slug>`, `path = openapi.json`, `auth_type = bearer`, `key =` the callback key. Existing/foreign tool servers are left untouched, and re-pairing adds no duplicates.
3. **Pushes the file bridge** (`ladan_file_bridge`) via `tools/create` (or updates it if already present), with no manual import.
4. **Sets the bridge valves:** `ladan_base_url = PUBLIC_BASE_URL`, `ladan_api_key =` the callback key, `owui_files_base_url =` the connection's base URL, `mode = auto`.
5. **Best-effort sets `ENABLE_FORWARD_USER_INFO_HEADERS=true`** via `configs/import`.
6. **Installs Ladan's curated knowledge prompts** (on by default, uncheck _Install knowledge slash-commands_ to skip), see [Curated knowledge prompts](#curated-knowledge-prompts).
7. **Optionally sets an announcement banner**, if you tick _Show a knowledge-base banner_. See [Announcement banner](#announcement-banner).

Pairing does **not** create a model preset. Binding a knowledge space to a specific model is the [per-grant provisioning](#provisioning-a-single-grant-to-a-model) flow's job, scoped to that space.

**Idempotency / unpair.** Re-pairing reuses the stored callback key (its cleartext is unrecoverable, so the already-installed secret is left as-is, and a genuine rotation is **Unpair → Pair**) and reconciles structure without duplicating tool servers. The curated prompts are upserted by `command` (a language switch removes the old-language set). **Unpair** revokes the callback key, removes the registered tool servers, deletes the bridge, and removes everything Ladan installed (prompts, the banner, each tracked in `owui_config` so only Ladan's own objects are touched). **Deleting** a paired connection offers the same cleanup inline: the delete dialog asks whether to also clear the OpenWebUI-side resources (an unpair) before removing the connection, on by default. If that cleanup fails (e.g. OpenWebUI unreachable) nothing is deleted, so you never orphan the tool servers/bridge/key with no Ladan record left to retry from.

**Managing the extras after pairing.** On a paired connection, **Manage** toggles the two extras (prompts, banner) on or off without re-pairing. It leaves the callback key, tool servers, and bridge untouched. A chatting operator does the same with the `update_openwebui_provisioning` management tool. `Source:` [`updateProvisioning` in `src/lib/openwebui/pairing.ts`](../src/lib/openwebui/pairing.ts).

**Reachability check.** After registering the tool servers, pairing asks OpenWebUI to verify it fetches each one (OpenWebUI's tool-server verify endpoint). Any it fails to reach are returned as `unreachableToolServers`, surfaced as a warning toast on pair and a persistent ⚠ badge on the connection, instead of a false "paired" success. The usual cause is a `localhost` `PUBLIC_BASE_URL` that the OpenWebUI **backend** doesn't resolve (inside its container `localhost` is OpenWebUI itself). Fix by pointing `PUBLIC_BASE_URL` at an address reachable from OpenWebUI (e.g. `http://host.docker.internal:3001` in local Docker dev) and re-pairing.

**Resetting for tests (dev only).** `bun run owui:clean` previews, `bun run owui:clean --yes` wipes Ladan/test artifacts from every stored connection (unpairs + clears tool servers, tools, banners, prompts, and any legacy assistant preset) so you exercise pairing from a clean slate. `Source:` [`scripts/clean-owui.ts`](../scripts/clean-owui.ts).

### Curated knowledge prompts

To make Ladan's retrieval discoverable to chat users who don't know the tool names, pairing installs a set of **public slash-command prompts** whose body steers the model to the right tool. These come from the **vendor-neutral recipe catalog** (the same recipes Eneo gets as MCP prompts), so they're shared across integrations and edited in one place (the **`/prompts`** operator page). See **[Prompt recipes](mcp-prompts.md)** for the catalog, the editor, and how recipes are authored.

The set is generated in the **organization's language** (from the seeded `grounding` server's `language` param, falling back to `MCP_DEFAULT_LOCALE`) and is **tool-gated**: only recipes whose required tools the pairing's callback key exposes are installed (e.g. no `/eservices` without an e-service collection). The default catalog is `overview` · `research` · `grounded_answer` · `factcheck` · `eservices` · `whats_new`.

A chatting operator re-runs the install/teardown mid-conversation with `provision_knowledge_prompts` / `remove_knowledge_prompts`, edits the catalog with `update_recipes`, or hand-authors one-off OpenWebUI prompts with `create_prompt` / `update_prompt` / `delete_prompt`. `Source:` [`src/lib/recipes/**`](../src/lib/recipes), [`src/lib/openwebui/recipe-projection.ts`](../src/lib/openwebui/recipe-projection.ts), [`src/lib/openwebui/prompts.ts`](../src/lib/openwebui/prompts.ts).

### Editable curated content

All of the above content (the slash-command recipes, the default model name + tool-aware system prompt, the starter chips, and the banner text + style) has a built-in default but is **operator-editable**, deployment-wide, under **Edit content** on the integration page (`/integrations/openwebui/content`). The model name + system prompt + chips seed a [grant-provisioned model](#provisioning-a-single-grant-to-a-model) when its fields are left blank (so the funnel-created model is turnkey); the recipes + banner apply on pair. The model is **override-with-default**: a single `openwebui_content` row holds per-field overrides, and any field left unset resolves to the coded default (generated in the org's language/name). The editor's per-section **Customize / Use default** toggle stores `null` to reset a field. `resolveOpenWebUiContent()` is the single source pairing, the MCP ops, and the funnel read, so an edit applies the next time you pair or provision a grant. A chatting operator does the same via the `get_openwebui_content` / `update_openwebui_content` management tools (audited as `admin.openwebui_content.update`). `Source:` [`src/lib/openwebui/content.ts`](../src/lib/openwebui/content.ts), [`src/lib/db/schema.ts`](../src/lib/db/schema.ts) (`openwebui_content`).

> **Per-deployment.** `openwebui_content` is a deployment **singleton**, like the `grounding` org config and the OpenWebUI/Eneo connections. Move it between environments by editing it per deployment.

### Turnkey model presets

Wiring a model to use Ladan well is normally several manual steps (system prompt, starter prompts, binding the bridge + tool servers). The [per-grant provisioning](#provisioning-a-single-grant-to-a-model) flow does it in one go: when you provision a grant to a **new** OpenWebUI model, Ladan creates a preset scoped to that grant's knowledge that bundles:

- a **system prompt** — your text, or, left blank, the curated tool-aware default (when to reach for `search_knowledge` vs `deep_retrieve` vs `overview`, the e-services/feeds tools, the file-bridge flow, and to always cite, in the org language),
- **starter chips** (`meta.suggestion_prompts`) on the empty chat screen, from the curated content,
- **tool bindings** (`meta.toolIds`): only the endpoints this grant reaches (`server:<n>`), plus the `ladan_file_bridge` tool if you tick "also enable file upload".

The system prompt + chips come from the [editable curated content](#editable-curated-content), so they stay vendor-neutral and edited in one place. The retired connection-wide "Knowledge Assistant" preset that pairing used to create has been replaced by this scoped, per-grant path.

> **Caveat: tool-server bindings are positional.** `server:<n>` refers to a tool server by its _index_ in OpenWebUI's list. If that list is reordered the binding drifts. Ladan recomputes the indices from the live list on every provision, but the reliable binding is the bridge (bound by stable id). You might still need to confirm **Function Calling = Native** and **File Context = off** on the preset per the [verified model settings](#verified-working-setup-v096-gpt-oss-120b). `Source:` [`src/lib/openwebui/provision-grant.ts`](../src/lib/openwebui/provision-grant.ts).

### Announcement banner

Ticking _Show a knowledge-base banner_ sets a single admin banner (id `ladan-knowledge-base`) via OpenWebUI's dedicated `configs/banners` route, announcing, in the org language, that the knowledge base is connected. Leave the text blank for a generated message or supply your own Markdown. The banner is reconciled by id (re-pair replaces it in place, **Unpair removes it**) and **foreign banners are never touched**. A chatting operator manages it with `set_knowledge_banner` / `clear_knowledge_banner` (`get_banner` reads the current list). `Source:` [`src/lib/openwebui/banner.ts`](../src/lib/openwebui/banner.ts).

**Prerequisite:** for a global/server-side tool server, `PUBLIC_BASE_URL` must be reachable from OpenWebUI's backend (pairing reports a notice, but doesn't verify reachability for you). For pull-mode file ingest, the same `URL_INGEST_ALLOW_PRIVATE_IPS` / `URL_INGEST_ALLOWLIST` rules as [Pull mode](#pull-mode-ladan-fetches-the-original-from-openwebui) apply.

**What pairing does _not_ automate** (the OpenWebUI side that isn't safe for it to own):

- **Model-preset fine-tuning.** Pairing leaves your model presets alone — binding a model is the [per-grant provisioning](#provisioning-a-single-grant-to-a-model) flow's job. Native function calling, File Context off, Builtin ▸ Knowledge Base off, the system prompt, and binding the tools to a model are yours to set per the [verified model settings](#verified-working-setup-v096-gpt-oss-120b). Even with a [turnkey provisioned preset](#turnkey-model-presets), confirm Native function calling + File Context off on the preset.
- **`ENABLE_FORWARD_USER_INFO_HEADERS` might need an OpenWebUI restart** to take effect. Pairing sets it best-effort and surfaces a notice rather than asserting success.

Source: [`src/lib/openwebui/pairing.ts`](../src/lib/openwebui/pairing.ts), [`src/lib/commands/openwebui.ts`](../src/lib/commands/openwebui.ts), [`integrations/openwebui/gen-tool-json.mjs`](../integrations/openwebui/gen-tool-json.mjs).

## Provisioning a single grant to a model

Pairing exposes servers to the whole connection under one callback key. The per-model alternative binds **one grant to one model**: you pick a grant (Access key), pick or create an OpenWebUI model, and Ladan installs that grant as the model's tool-server bearer and binds only the endpoints the grant reaches. Use it when a model needs a narrower scope than the connection-wide pairing, or to attach a freshly created grant to a model in one step.

Two entry points, both backed by the same `provision_grant_to_target` command:

- **Grant creation.** The last step of the `/api-keys` create wizard ("Provision to integration", optional) attaches the new grant as you create it. (The goal funnel's "Ready in your team's chat" step provisions through the same path.)
- **Grant page.** The Connect tab of an existing grant has a Provision panel to attach, view, or tear down a binding.

When you **create** a model here, the base-model picker is filtered to chat-capable models (embedding/audio/image models are hidden), the model id auto-derives from the name, and the new preset is seeded turnkey: the system prompt defaults to **this grant's steering prompt** (tailored to the exact tools the grant exposes — the same text shown on the grant page) and the starter chips to the grant's knowledge-space example questions. See [Turnkey model presets](#turnkey-model-presets).

**Who can use the model.** On the create branch you also pick the preset's **access** — the same control as OpenWebUI's own preset editor, which maps to the model's `access_control`. The default is **Everyone** (`access_control: null`, the org-wide preset every user sees). Choosing **Specific groups** restricts it to the OpenWebUI groups you select: Ladan sets `access_control.read.group_ids` to those groups and leaves `write` empty, so the chosen groups can use the model but only the owner/admins can edit it. The group list comes from the connection's admin token, so it shows every group on the instance (groups are defined under _Admin ▸ Users ▸ Groups_, often OIDC-synced). This is orthogonal to the grant: the grant scopes **what knowledge** the model retrieves, the group scopes **which users** may chat with it. Access is **only** set on models Ladan creates — provisioning to an existing model never touches its `access_control`.

**Provisioning to an existing model is additive.** The Ladan steering prompt is wrapped in `===== LADAN KNOWLEDGE TOOLS … =====` begin/end markers and inserted into the model's system prompt: the rest of the operator's prompt (and their chips) is left untouched, and re-provisioning replaces ONLY the fenced section. Unprovisioning removes that section again. A model **Ladan created** is instead disabled on unprovision (never deleted — operator customizations survive), see above.

The grant **is** the credential. Ladan never stores grant cleartext, so provisioning **rotates** the grant to obtain a fresh bearer and installs it. A grant binds at most one target, so provisioning rejects a grant that is revoked, is `chat`/`provisioning`-surface, already backs a completion endpoint, or is already bound elsewhere. It also rejects an endpoint already registered on the connection (by pairing or another provisioned grant), because an OpenWebUI tool server is keyed by URL and one URL carries one key. Reuse the existing exposure or scope the grant to other collections.

**Unprovision** unbinds the grant from the model and removes its tool-server entries (keeping any URL another provisioned grant on the connection still uses). For a model **Ladan created**, it also **disables** that model in OpenWebUI (hides it from the picker so users don't hit a now-tool-less, broken model) — it never **deletes** it, so any customizations the operator later added in OpenWebUI (extra knowledge, params, prompts) survive; an operator's pre-existing model is only unbound, never disabled. It **rotates** the grant's token rather than revoking it: the bearer installed in OpenWebUI is invalidated, but the grant stays active and keeps its scope, so you can re-provision the **same** grant to a model again without minting a new one (its value is the scope; the token is a regenerable credential). If a grant is left revoked some other way, the grant page's provision panel offers **Regenerate token** (a rotate, which clears the revoke) to bring it back. A chatting operator drives the same flow with `provision_grant_to_target` / `unprovision_grant_from_target` / `get_grant_target_binding`.

Source: [`src/lib/openwebui/provision-grant.ts`](../src/lib/openwebui/provision-grant.ts), [`src/lib/openwebui/tool-servers.ts`](../src/lib/openwebui/tool-servers.ts), [`src/lib/grants/target-bindings.ts`](../src/lib/grants/target-bindings.ts).

## Security

Adding Ladan over OpenAPI means OpenWebUI's admin gate is no longer what protects it. **Ladan's per-grant authorization is the access-control boundary.** Scope each grant to exactly the collections and capabilities it needs (the collection + capability ceilings), keep the explicit-only `openwebui_admin` capability off ordinary knowledge keys, and rotate keys you no longer trust. See [Access model](./access-model.md) and [Integrations and authentication model](./integrations.md).
