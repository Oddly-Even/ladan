# Add Ladan to OpenWebUI (OpenAPI tool server)

[OpenWebUI](https://openwebui.com) lets any user add an **OpenAPI tool server** by URL — no admin role required (unlike its native MCP integration, which is admin-gated). Ladan projects every `api_key` / `none` MCP server as an OpenAPI tool server, so a Ladan knowledge endpoint drops straight into OpenWebUI as a set of tools.

This is the same server you manage under `/mcp-servers`, exposed over a second protocol. For the full model — which tools project, the curated subset, and the security implications — see [MCP servers → OpenAPI tool-server projection](./mcp-servers.md#openapi-tool-server-projection).

> **How OpenWebUI calls tool servers (verified, v0.9.6):** a _user-configured_ OpenAPI tool server is called **from the browser** (not the OpenWebUI backend). The browser sends `Authorization: Bearer <your key>`, `Content-Type: application/json`, and an automatic per-chat `X-Session-Id` header. Two consequences: your Ladan host must be reachable from the user's browser, and Ladan's CORS allow-lists `X-Session-Id` (it does). The `X-Session-Id` is what makes file-workbench work — see below.

## Setup

1. **Have an `api_key` (or `none`) MCP server.** Create one from a template under `/mcp-servers` (e.g. the `knowledge` template bound to a Collection). `oauth`-mode servers are not projectable.
2. **Mint an API key with access to it.** Under `/api-keys`, create a key scoped to the server (or a global key). Copy the cleartext — it is shown once.
3. **Copy the OpenAPI URL.** On the server's detail page, the **OpenAPI tool-server URL** panel shows:

   ```
   https://<your-ladan-host>/mcp/<slug>/openapi.json
   ```

4. **Add it in OpenWebUI.** Settings → Tools → add an OpenAPI tool server. Paste the URL, and paste the API key from step 2 as the bearer token / API key. (`none`-auth servers need no token.)
5. OpenWebUI fetches the spec and registers one tool per `POST /tools/{name}` operation (e.g. `search_knowledge`). Ask a question in chat that needs the knowledge — the model calls the tool and the grounded results come back as the tool response.

## What carries over — and what doesn't

- **Projected:** stateless request/response tools — `search_knowledge`, `grounding`, `browse_documents`, `get_document`, recent-changes, e-services, feeds. Each tool's arguments and the JSON it returns match the MCP wire byte-for-byte (`content` / `structuredContent` / `isError`); citation metadata rides along inside the `resource` blocks.
- **Projected with a session (api_key servers only):** file-workbench — `ingest_urls`, `qa`, `summarize`, `list_files`, `delete_file`, table tools. They share a per-chat store keyed on `X-Session-Id` (see "Working with files").
- **Not projected (MCP-only):** `ask_user` (OpenWebUI supports interactive prompts only for native Python tools), `deep_retrieve` / `overview` (emit progress and run long), and the management control plane. Use the native MCP endpoint (`/mcp/{slug}`) for those.
- **Progress:** OpenWebUI can push one-way tool events via `X-Open-WebUI-*` headers, but the projected tools don't emit progress, so this is unused today.

## Working with files

File-workbench is a multi-call flow — `ingest_urls` mints a `file_id`, then `qa` / `summarize` reference it — so it needs session continuity. OpenWebUI's automatic per-chat **`X-Session-Id`** header supplies it: Ladan derives a stable session id from it (namespaced by your API key) and scopes the uploaded files to that chat. So ingest and a later question in the **same chat** share one file store; a different chat (or a different key) can't see those files. This works on **`api_key` servers only** (Ladan needs an accountable identity to namespace + meter uploads); `none` servers project stateless tools only.

**Getting a file in — use a URL.** OpenWebUI does **not** hand an attached chat file to an OpenAPI tool server (the tool only receives the JSON args the model chose; the file goes into OpenWebUI's own context, not the tool). So the model can't "ingest the file you dropped" directly. Instead, ingest from a URL:

1. Stage the file to Ladan: `POST /api/uploads` with your API key as the bearer (`multipart/form-data`, field `file`). It returns `{ url }` — a Ladan-hosted, short-lived URL.
2. Have the model call `ingest_urls` with that URL. `ingest_urls` reads the bytes server-side and returns a `file_id`.
3. Ask about it with `qa` / `summarize` in the same chat.

**Smoother "drop a file in chat" UX (optional bridge).** A native OpenWebUI **tool** _can_ access the attached file (via OpenWebUI's `__files__`), so it can do the staging step for the user. A prototype ships at [`integrations/openwebui/ladan_file_bridge.py`](../integrations/openwebui/README.md): paste it into OpenWebUI ▸ Workspace ▸ Tools, set its Valves (`ladan_base_url`, `ladan_api_key`), and enable it alongside the Ladan OpenAPI tool server. Then the model can ingest a dropped file directly — the bridge stages it to `/api/uploads` and hands back the URL for `ingest_urls`. This runs entirely on the OpenWebUI side; Ladan's surfaces stay unchanged. (OpenWebUI's own `/api/v1/files` store is auth-gated to OpenWebUI and not reachable by Ladan, so it can't bridge the file — hence staging to Ladan's `/api/uploads`.)

### Required model settings for the bridge (verified, v0.9.6)

The bridge only fires if the model is actually configured to call tools. On the model preset (Workspace ▸ Models ▸ _your model_):

- **Function Calling = Native** — set this in the model's **Advanced Params**, not just the chat 🔧 toggle or the global gear. Those leave the model's `function_calling` unset, and OpenWebUI falls back to prompt-parsing mode, which weaker models "satisfy" by _narrating_ a fake tool call in prose instead of emitting a real one.
- **File Context = OFF** (Capabilities). When ON, OpenWebUI embeds the attached file and injects it as context (you'll see "Retrieved 1 source" in the reply). The model then answers from that injected text and skips the tools entirely — often inventing a convincing but fictional "Step 1 / Step 2" tool-call narrative. The bridge reads the original file bytes, so File Context is not needed.
- **A system prompt that names the sequence and demands autonomy**, e.g.: _"To work with an uploaded file you MUST, in order: call `stage_attached_files_to_ladan`, then `ingest_urls` with the returned URL, then `qa`. Run them without pausing to ask between steps. Never answer from injected/retrieved content."_
- **Use a strong tool-calling model.** Weak function-callers (e.g. small Gemma variants) won't reliably emit native tool calls.

**The audit log is the only proof.** A chat that _says_ it uploaded and ingested can be fabricated from injected RAG content. Confirm a real run in Ladan's `audit_log`: `file.upload.accept` → `file.ingest.start`/`finish` → `mcp.tool.call ingest_urls` → `mcp.tool.call qa`. If those rows aren't there, it didn't happen.

> **OpenWebUI version note.** The bridge reads the original bytes via OpenWebUI internals (`Files.get_file_by_id` + `Storage.get_file`). On v0.9.x `Files.get_file_by_id` is **async** and the bridge `await`s it; `Storage.get_file` is sync and returns a local path. If a future OpenWebUI changes that API the bridge surfaces the failure reason in its tool output, so update `_load_bytes` accordingly. Source: [`integrations/openwebui/ladan_file_bridge.py`](../integrations/openwebui/ladan_file_bridge.py).

### Default-on in every chat (admin/global tool server)

There are two ways to register an OpenAPI tool server, and they enable differently:

- A **per-user Direct** server (each user adds it under their own **Settings ▸ Tools**) is called **browser-side** and is **armed per chat** — you re-enable it in every new chat.
- An **admin/global** server (an admin adds it once) is called **server-side** and is **available to all users across all chats** — no per-user, per-chat arming.

For default-on, register the file-workbench server as an **admin/global** tool server:

1. **Admin Panel ▸ Settings ▸ Integrations ▸ Manage Tool Servers ▸ Add Connection (+)**. Set the URL to the server's **base** path and the bearer key. Admin/global servers are called **server-side** (from the OpenWebUI backend, not the browser), so use a backend-reachable host — e.g. `http://host.docker.internal:3001/mcp/<slug>` in a containerized dev setup, or `https://<your-ladan-host>/mcp/<slug>` in production. **Do not append `/openapi.json`** — OpenWebUI adds its `path` (default `openapi.json`) to the base, so a URL ending in `/openapi.json` becomes `.../openapi.json/openapi.json` → 404 → no tools register (`ingest_urls` shows up as "tool not found"). Remove any duplicate per-user **Direct** connection (your personal Settings ▸ Tools) so the server isn't registered twice.
2. **Set `ENABLE_FORWARD_USER_INFO_HEADERS=true`** on OpenWebUI (env var; restart required). The server-side path never sends `X-Session-Id`; with forwarding on, OpenWebUI sends the chat id as **`X-OpenWebUI-Chat-Id`** (its `FORWARD_SESSION_INFO_HEADER_CHAT_ID` default), which Ladan accepts as the per-chat session key — so file-workbench continuity (`ingest_urls` → `qa` share one store) is preserved. Without this, server-side file tools get no session and 400.
3. **Disable OpenWebUI's builtin Knowledge Base tool** for the model (Workspace ▸ Models ▸ _your model_ ▸ Builtin Tools ▸ uncheck **Knowledge Base**). It exposes builtin tools like `view_knowledge_file` that read OpenWebUI's _own_ extracted copy of the attached file — a capable model will take that shortcut and answer without ever calling Ladan (you'll see `view_knowledge_file` instead of `ingest_urls`/`qa`, and the Ladan audit log stays empty). Disabling it forces the model down the Ladan path.
4. Keep the **Python bridge** bound to the model (Workspace ▸ Models ▸ Tools) — even an admin tool server never receives the dropped file (`__files__`), so the bridge still does the staging step. (The bridge is a Workspace tool, which _is_ model-bindable; OpenAPI tool servers are not, which is why default-on for them goes through the admin/global registration above rather than a model binding.)

> **Trade-off.** The per-user **Direct** server is the quickest to add (no admin, no env var) but is re-armed per chat. The **admin/global** server is default-on for everyone and survives across chats. Both keep sessions working — via `X-Session-Id` (Direct, browser-side) and `X-OpenWebUI-Chat-Id` (global, server-side) respectively.

## Security

Adding Ladan over OpenAPI means OpenWebUI's admin gate is no longer what protects it — **Ladan's per-key authorization is the access-control boundary**. Scope each API key to exactly the server(s) it should reach (restricted keys via `api_key_mcp_server`), and rotate keys you no longer trust. See [Integrations and authentication model](./integrations.md).
