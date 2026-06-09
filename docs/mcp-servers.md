# MCP servers

Ladan publishes knowledge to AI clients as **MCP servers**. Each one is a standards-compliant Streamable HTTP endpoint at `/mcp/{slug}`. This page covers how servers and keys split responsibility (the mental model), the kinds of server (universal, template-backed, gateway), the built-in templates, progressive tool discovery, and the optional `ask_user` tool.

For the retrieval strategies the knowledge tools implement, see [RAG retrieval modes](./rag-retrieval-modes.md). For how callers authenticate, see [Integrations and authentication model](./integrations.md) and [OAuth setup](./oauth.md).

## Servers, keys, and scope (the mental model)

Two objects, two jobs. Keep them distinct:

- A **server** (`mcp_server`) is a **universe + infra + an addressable endpoint**. It owns what is a _deployment_ concern: the `/mcp/{slug}` URL, the auth mode (`api_key` | `oauth` | `none`), the template that fixes _which tool kinds are even possible_, the model bindings (embedding for intake, completion for deep_retrieve/overview, rerank), file TTLs + per-session caps, the `types` ceiling, and the collection set that bounds the embedding-coherent universe. Servers no longer multiply per use-case, only on bounded **infra** axes (a different embedding model, a different auth mode, a genuinely different profile). A handful, not one-per-assistant.
- An **api_key** is the **selection within a server's universe**. It carries the _per-consumer_ scope: which servers (the server axis), which collections, and which capability bundles. It only ever **narrows**. You mint a key per consumer (e.g. one per Eneo / OpenWebUI assistant), never a server.

**In the operator UI these two objects are labeled to match their roles.** The server surface is **Endpoints** (`/mcp-servers`, under _Knowledge_), a rare infra mount point you create only for a new auth mode or embedding model. The key surface is **Access** (`/api-keys`, under _Administration_), the day-to-day per-integration grant you create to give an assistant/agent/OpenWebUI scoped access. The Access detail's **Connect** panel shows the endpoint URL(s) a grant reaches together with its one-time bearer. An Endpoint's **Grants using this endpoint** panel shows the reverse (`none`/`oauth` endpoints show an explainer there instead, since they are not governed by grants).

**The ceiling chain.** Scope composes top-down, each layer a subset of the one above:

```
deployment
  ⊇ minting credential   (the creator ceiling — what an assistant-creator may even grant)
    ⊇ assistant key      (collections + capabilities baked into the key)
      ⊇ per-request selection   (a future axis — Mode B / OWUI per-user)
```

Ladan enforces each `⊆` at the right point: the **creator ceiling at mint time** (attenuation: a scoped key can't mint a broader one) and the **assistant key at the per-request server build** (tool filter + collection clamp), so the MCP wire and the OpenAPI projection inherit it identically. This is defense-in-depth. The gate is Ladan's, not only the consumer's UI.

**Ladan models no "assistant".** The assistant↔key mapping lives in the consumer (Eneo holds it). Ladan ships **one generic primitive** (the per-key scope), and the consumer composes "assistants" on top of it.

**Two credential modes at invocation** (the ceiling _source_ swaps, but the enforcement clamp is identical):

- **Mode A: assistant credential (shipped).** The consumer calls with the assistant's scoped key. Every caller gets the scope the creator defined. The human caller is audit-only, not a scope input.
- **Mode B: caller-delegated / on-behalf-of (Phase 2, not yet built).** The consumer forwards the end-user's identity. Effective scope = caller entitlements ∩ assistant scope. Same assistant, different knowledge per caller. It drives both Eneo on-behalf-of and OpenWebUI per-user visibility, and layers onto the _same_ clamp as a third ceiling source, with no new enforcement point.

For the operator "how" (the pickers, the capability bundles, and the enforcement files), see [Caller-scoped API keys](#caller-scoped-api-keys-collections--capabilities) below.

Source: `src/lib/auth/api-keys.ts` (`resolveApiKeyCeiling`), `src/lib/mcp/server.ts` (capability filter + collection clamp), `src/lib/mcp/tools/capabilities.ts` (bundles), `src/lib/commands/api-keys.ts` (mint-time attenuation).

## Kinds of server

| Kind                | What it is                                                                                                                                                                                                      |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Universal**       | An auto-provisioned endpoint keyed by an embedding model. Exposes the full tool surface over _all_ collections of that model, resolved dynamically (`kind='universal'`, `embedding_model_id` set, no template). |
| **Template-backed** | A server materialized from one template (knowledge, file-workbench, …) that owns its own tools (`members` NULL).                                                                                                |
| **Gateway**         | A composite endpoint that re-exposes the tools of one or more existing servers under a single `/mcp/{slug}` (non-empty `members`).                                                                              |

The server list under `/mcp-servers` has type tabs (**All · Servers · Gateways**) that filter on this distinction (`type` query param). A gateway carries a **Gateway** badge.

### Universal endpoints

Creating a Collection ensures the universal endpoint for its embedding model exists (`ensureUniversalEndpointForEmbeddingModel`, an idempotent upsert, one row per `(embedding_model_id, auth_mode)`, deterministic `universal-<seq>` slug). Collections "join" the endpoint implicitly by sharing the model: there is no per-collection server, no join row, and no parameter list. `search_knowledge` (and `browse`/`get`/`recent_changes`, plus `deep_retrieve`/`overview` and the file workbench when deployment-default completion/transcription models exist) always run over **all** collections of the model at request time. A freshly-created collection is searchable instantly. A deleted one drops out with no cleanup, and the endpoint persists for the model's remaining collections.

The consequence operators must know: a universal endpoint has **no per-collection privacy**. Every collection of a model is reachable through it. Per-consumer narrowing is the api_key's job (the [collection + capability ceiling](#caller-scoped-api-keys-collections--capabilities)), not a property of the endpoint.

Source: `src/lib/mcp/templates/universal.ts` (materializer), `src/lib/mcp/provisioning.ts` (`ensureUniversalEndpointForEmbeddingModel`), `src/lib/providers/collections.ts` (ensure-on-create), `src/lib/providers/collections.ts` `listCollectionsByEmbeddingModel` (dynamic membership).

### Template-backed endpoints

Create one from **Endpoints → New endpoint**: pick a template, name it, choose an auth mode, and fill the template's parameters (which tools to expose and the model each uses, including the synthesis / judge / rerank / groundedness models and the groundedness sampling rate). Edit those same parameters later from the endpoint detail page's **Configuration** card. Both share one form and run through the resolve-defaults then validate pipeline, so a blank model falls back to its deployment default and a required-but-missing field fails the save with the exact path. The same parameters are also settable over the management MCP and declarative `/config` for scripted setup.

Source: `src/app/[locale]/(app)/mcp-servers/_components/template-parameter-form.tsx` (the shared form), `src/app/[locale]/(app)/mcp-servers/_components/new-endpoint-dialog.tsx`, `src/app/[locale]/(app)/mcp-servers/[slug]/_components/endpoint-config-card.tsx`, `src/app/actions/mcp-templates.ts` (`createServerFromTemplateAction` / `updateServerParametersAction`).

## Templates

A template defines a parameter form and the set of tools a server exposes. The built-ins:

| Template (`id`)       | Name                                  | Tools exposed                                                                                                  |
| --------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `knowledge`           | Knowledge search                      | `search_knowledge`, optional `deep_retrieve`, `overview`, `browse_documents`, `get_document`, `ask_user`       |
| `file-workbench`      | File workbench                        | `ingest_urls`, `qa`, `summarize`, `list_files`, `delete_file`                                                  |
| `audio-transcription` | Audio transcription                   | `ingest_audiofiles`, `transcribe`, `audio_metadata`, `list_files`, `qa`, `summarize`                           |
| `grounding`           | Chat grounding                        | `get_chat_grounding`                                                                                           |
| `open-eplatform`      | Municipal e-services (Open ePlatform) | `search_eservices`                                                                                             |
| `feeds`               | RSS/Atom feeds                        | `search_feeds`                                                                                                 |
| `management`          | Management (admin control plane)      | ~80 operator tools behind discovery (`list_collections`, `create_mcp_server`, …)                               |
| `openwebui-models`    | OpenWebUI model admin (integration)   | `list_models`, `list_base_models`, `get_model`, `update_model`, `create_model`, `toggle_model`, `delete_model` |

- **`knowledge`**: semantic search over a set of Collections. See [RAG retrieval modes](./rag-retrieval-modes.md). All referenced Collections must share one embedding model. It optionally **accepts file uploads** too (`enable_file_upload` adds `ingest_urls`/`qa`/`summarize` over ad-hoc files, blended with the server's collections). Toggle **Expose search_feeds** to add the feed tool alongside `search_knowledge` for a mixed Collection. Toggle **Expose browse_documents** / **Expose get_document** to add metadata enumeration (list / count / page documents) and exact full-document fetch. This is the non-ranking surface for "list all documents about X", "how many mention Y", and "open this one in full" (see [RAG retrieval modes](./rag-retrieval-modes.md#specialized-browse_documents-and-get_document)). Toggle **Expose overview** (with a synthesis model) to add a tool that returns a finished, cited "lägesbild" synthesized across many sources (see [Overview](./rag-retrieval-modes.md#overview-corpus-synthesis)).
- **`file-workbench`**: ad-hoc file Q&A and summarization for chat-style hosts. See [File uploads and file-workbench](./file-workbench.md).
- **`audio-transcription`**: upload audio in chat, transcribe with timestamps, then ask questions. See [Audio transcription](./audio-transcription.md).
- **`grounding`**: `get_chat_grounding` returns today's date plus operator-configured organization context (name, language, timezone, free-form extras), so a chat LLM answers date- and org-sensitive questions correctly. No retrieval, no model required.
- **`open-eplatform`**: `search_eservices` over an Open ePlatform municipal e-service Collection, returning structured service records.
- **`feeds`**: `search_feeds` over a Collection of RSS/Atom feed sources: topical search plus a recency listing (latest first) with publish-date and category filters, returning structured per-entry records. Setup either creates a `crawlType=feed` source from a feed URL (or a page that autodiscovers one), or, when reusing a collection that already holds feed sources, binds to it with no URL needed. See [Feeds](./crawling.md#feeds-rssatom).
- **`management`**: the operator control plane over MCP: ~80 tools covering anything the admin UI does (manage collections, sources, MCP servers, API keys, providers/models, users, evaluations, files). Admin-only, behind progressive discovery, with elicitation-gated destructive actions. Attach only to an `api_key`-auth server (a key granted access carries admin authority). See [Management MCP server](./management-mcp.md).

- **`openwebui-models`**: an opt-in **integration** template (not a knowledge surface): its tools call an external OpenWebUI instance's admin model API to configure that instance's workspace model presets (system prompt, parameters, base model) from chat. It is `hidden` from the generic template gallery and provisioned from the dedicated OpenWebUI admin page (`/integrations/openwebui`), which supplies the encrypted connection (base URL + admin token) the tools call. Mutating tools confirm before running. See [Configuring OpenWebUI model presets from chat](./openwebui.md#configuring-openwebui-model-presets-from-chat-reverse-direction). `Source:` `src/mcp-templates/openwebui-models.ts`, `src/lib/openwebui/`.

> A development-only `apps-demo` template exists for exercising the MCP Apps flow. It is never registered in production (`NODE_ENV === "production"` skips it), so it never appears in the operator template list. The `openwebui-models` template is `hidden` for a different reason: it's an integration provisioned from its own admin surface, not the gallery.

Adding a template is a one-file change in `src/mcp-templates/` plus a `registerMcpTemplate(...)` line in `src/mcp-templates/index.ts`.

### Per-tool configuration surface

For a template with switchable tools (`knowledge`), the detail page shows one **card per tool** with an on/off switch, including the tools that aren't currently exposed (shown dimmed). The always-on core tool (`search_knowledge`) carries an "always on" badge instead of a switch, with its own settings (interactive result cards, rerank model) in its disclosure. Flipping a tool on:

- **needs no model** (e.g. `ask_user`, `browse_documents`): saves immediately.
- **needs a model** (e.g. `overview` needs a synthesis model, `deep_retrieve` a judge model): expands the card to collect the model inline. Save is blocked until the required model is picked. A flag that exposes several tools at once (`enable_file_upload` exposes five file tools) is one grouped card.

The full tool catalog (active and inactive) is derived by probing the template's pure `materialize(params)` (flip one flag, diff the tool list), so `materialize` stays the single source of truth and adding a new tool kind needs no UI change. Saving runs `materialize` server-side (`assertUniqueTemplateToolNames`), so a config that enables a tool without its required model is rejected before it breaks the live `/mcp/{slug}`. Collections (the server's data source) keep a compact **Data source** header with its own editor. Templates without switchable tools (their only flags are locked, e.g. file-workbench's always-on upload) keep the plain tool list + Configuration box.

Source: `src/lib/mcp/templates/tool-capabilities.ts`, `src/app/[locale]/(app)/mcp-servers/[slug]/_components/tool-capability-card.tsx`, `…/data-source-panel.tsx`, `src/lib/mcp/templates/description-policy.ts` (`assertUniqueTemplateToolNames`).

### File intake is a capability, not a template

Whether a server **accepts file uploads** is derived from its tools, not from a hardcoded template list: a server accepts uploads iff its materialized tool set includes a file-intake tool (`ingest_urls`). Any template opts in by emitting the shared file-tools bundle (`fileToolDefs` in `src/mcp-templates/shared/file-tools.ts`). `file-workbench` and `audio-transcription` are built on it, and `knowledge` opts in via `enable_file_upload`. There is no template id to add to an allowlist.

**Uniform configuration.** File upload presents as an "Accept file uploads" toggle with its file settings (models, TTL, cap, session behaviour) nested beneath it. On `knowledge` the toggle is switchable and lives on its own tool card (the [per-tool surface](#per-tool-configuration-surface)). On `file-workbench`/`audio-transcription` it is **locked on** (file upload is the template's purpose: always on, can't be deactivated) and shown in the Configuration box.

**The embedding model follows the collections.** Uploaded files and a server's collections are searched together, so they must share one embedding model. The uploaded-file embedding model is therefore **derived from the server's collections whenever it has any**. `knowledge` (always has collections) never asks for it. `file-workbench`/`audio` derive it from pinned collections and only ask when there are none. Pinning collections that don't share a model is rejected at save (`deriveFromCollections` flag + `deriveCollectionBoundModels`). Audio acceptance is likewise derived: a server accepts audio only when its intake tool carries a transcription model. Template-materialized tool names are checked for uniqueness at save time, so two file-capable features in one server can't collide.

**Omitted models fall back to the deployment default.** Each model kind has a deployment-wide **default** set under Providers (the first model registered of a kind auto-becomes its default, and an operator moves the default with the star toggle). When a template's `embedding`, `completion`, or `transcription` model parameter is left blank at provision/edit, it is back-filled from that default, so an operator (or an upstream integration provisioning over the REST/MCP API) need not repeat the model id on every server. This resolution runs server-side on **every** entry path (operator UI create/edit, REST `POST /api/mcp-servers`, paired-collection setup), so the surfaces never drift. A parameter hidden behind an off toggle is not filled, and an explicit pick always wins. **Rerank is deliberately excluded**. A blank reranker means "plain dense ranking", so it is never auto-enabled. The operator must pick a rerank model explicitly. If a required model is blank _and_ no default of that kind is configured, save fails with the exact missing-field path.

Source: `src/lib/mcp/tools/capabilities.ts`, `src/mcp-templates/shared/file-tools.ts`, `src/lib/mcp/templates/collection-derived-models.ts`, `src/lib/mcp/provisioning.ts` (`resolveTemplateParameterValues`, `fillModelDefaults`), `src/lib/files/mcp-upload.ts`.

### Multiple upload-capable servers on one client

Tool names are **not** namespaced across separate server connections. That is the MCP host's job, not Ladan's (the gateway `prefix__tool` scheme below only applies _within_ one unified server). So a client connected to two upload-capable servers sees two `ingest_urls` (and two `qa`, `summarize`, …). Three things keep the model from confusing them:

- **Auto-scoped descriptions.** Ladan appends a deterministic, server-specific suffix to each server's `ingest_urls` / `qa` / `summarize` description, naming the server (and the collections it answers over, when any) and reminding the model that _a file is only visible to the server it was ingested on, so ingest and the follow-up qa/summarize must stay on the same server._ Two otherwise-identical ingest tools therefore read differently with zero operator effort. The suffix is dropped when an operator sets an explicit description override (the override is then the whole description).
- **A server-bound `file_id`.** A `file_id` is scoped to its `(server, session)`. Calling `qa` on the wrong server returns a corrective error that names _this_ server and tells the model to re-ingest here or call qa on the server where it ingested. It stays opaque about whether the id exists elsewhere.
- **Operator levers.** Every file-capable template's tool descriptions are operator-editable (generate or hand-write copy on the server's detail page) on top of the auto suffix. For full name isolation, prefer a **gateway** (below): bundle the servers behind one endpoint and give each a prefix, so the client sees `kb__ingest_urls` vs `audio__ingest_audiofiles` and never collides.

Source: `src/lib/mcp/templates/materialize.ts` (`buildServerScopeSuffix`), `src/lib/mcp/tools/file-workbench/authorize.ts`.

### Tool call flow preview

Every tool card on a server's detail page has a **View flow** button. It opens a modal (focused on that tool, with a sidebar to switch between the server's other tools) that renders the tool's call flow as a top-to-bottom node timeline: a single-call tool reads `request → execute → response`, while the multi-hop graphs expand into their real internal phases (`deep_retrieve`: analyze → retrieve → grade, looping back to retrieve until sufficient → assemble, and `overview`: retrieve → map → reduce). It is a **conceptual preview** derived from the graph definitions, not a recorded call. The node shape carries a stable per-step `id` that lets a future iteration overlay real per-call input/output and status. `tool-flow-spec.ts` holds structure only (ids, node types, loop edges, message keys). The step titles and descriptions are localized chrome in `McpServers.toolFlow` (sv + en).

Source: `src/lib/mcp/tools/tool-flow-spec.ts`, `src/app/[locale]/(app)/mcp-servers/[slug]/_components/tool-flow-dialog.tsx` + `…/tool-flow-provider.tsx`, `src/messages/{sv,en}.json` (`McpServers.toolFlow`).

## Tool titles localize to the deployment locale

A tool's **title** (the human-readable display label a host/LLM shows, distinct from the wire `name`) is rendered in the deployment's default locale, set by `MCP_DEFAULT_LOCALE` (`sv` | `en`, default `sv`). E.g. `ask_user` reads "Fråga användaren om mer information" on a Swedish deployment and "Ask the user a multiple-choice question" on an English one. This covers **titles only** (tool **descriptions** stay English, the primary tool-selection signal the LLM reads) and is independent of the operator-UI language. An explicitly-set title (a template that names the title, or a future per-server override) wins over the localized default. The catalog lives in `src/lib/mcp/i18n/tool-titles.ts`. Add a Swedish title there when introducing a new tool kind.

Source: `src/lib/mcp/i18n/tool-titles.ts`, `src/lib/config.ts` (`MCP_DEFAULT_LOCALE`).

## Server description

Every server carries an optional **operator-facing description** (`mcp_server.description`), a free-text summary of what the server is for. It is purely admin-UI chrome: shown on the server list card and detail page, and folded into the list search box so operators filter a crowded deployment by purpose, not only by name. It is **never sent over the `/mcp/{slug}` wire**. The MCP `initialize` response is left to `serverInfo` (name/version), and operator chrome and LLM guidance stay separate.

The protocol's optional `instructions` field, by contrast, **is** populated, but from LLM guidance, not the operator description. At `initialize` Ladan returns a per-grant **assistant steering prompt** that tells the host model to USE the tools rather than answer from memory, with the modular add-ons (files, ask_user, gateway discovery, …) selected from the tools the calling grant actually exposes. It is generated from the resolved, capability-filtered tool list (`src/lib/mcp/steering-prompt.ts`, injected in `src/lib/mcp/server.ts`), so it is specific to each grant and reflects the exposure mode. A code-mode gateway prepends its names-only tool index before the steering prompt. Hosts that fold `instructions` into their system prompt (the in-app playground does, as do many MCP clients) get this steering with no copy-paste. The same text is also offered as a copy-paste block on the grant and Eneo surfaces for hosts whose prompt can't be configured programmatically. `Source:` [`src/lib/mcp/steering-prompt.ts`](../src/lib/mcp/steering-prompt.ts), [`docs/consuming-servers.md`](./consuming-servers.md).

A **description assistant** drafts one on demand from the detail page: it gathers what the server exposes (template + materialized tools + collection/source context for template-backed servers, member servers for gateways, tool rows for freeform servers) and asks the deployment helper model for a short summary, pre-filling the editor with a word-level diff for the operator to review and commit. Unlike tool descriptions (English, LLM-facing), the draft is written in the operator's current UI locale, since it is human-facing. The assistant requires a helper completion model configured under Providers. Without one the generate action surfaces a "choose a helper model" error.

Source: `src/lib/ai-helpers/server-descriptions.ts`, `src/lib/ai-helpers/helper-completion.ts`, `src/app/[locale]/(app)/mcp-servers/[slug]/_components/server-description-actions.tsx`, schema column `mcp_server.description`.

## Gateway (unified) servers

A **gateway** server bundles the tools of several existing servers behind one endpoint. The operator picks member servers and gives each a short **prefix**. The gateway re-exposes every member tool as `prefix__toolName` so bundles from different members never collide. A gateway owns no template of its own, only a `members` array and an optional `discoveryConfig`.

Why use one:

- **One connection, many corpora.** A client connects to a single `/mcp/{slug}` instead of juggling N separate bearers and URLs.
- **No re-templating.** Compose servers you already run. Add or remove members without changing the gateway's URL.
- **Non-escalating access.** A member's tools appear to a caller **only if that caller's own credential would independently pass the member's auth check**. A bearer scoped to the gateway plus `kb-sales` sees `sales__*` tools but never `kb-eng__*`. There is no privilege escalation through composition.

Constraints enforced at save time:

- At least one member. Prefixes match `^[a-z0-9_]{1,32}$` and are unique.
- Each member must exist and be **non-unified**. Gateways cannot nest.
- Two members must not produce the same final tool name.
- Members deleted after creation are skipped at request time with a warning (the `members` jsonb holds no FK).

Create or edit a gateway from the **New** menu on the `/mcp-servers` page (member picker + prefix inputs), or the **Edit members** panel on a gateway's detail page. Member tools execute under their **own** server identity (slug, storage, parameter resolution). The gateway is a façade, not a re-owner.

## Progressive tool discovery

A gateway's catalog grows large. Rather than flood `tools/list`, enable **progressive tool discovery** (`discoveryConfig.enabled`), Ladan's server-side mirror of the Tool Search Tool pattern:

1. `tools/list` initially returns only two meta-tools, **`search_tools`** and **`load_tools`**, plus any **pinned** tools (`discoveryConfig.pinned`, always visible).
2. The model calls `search_tools` with keywords and gets a BM25-ranked shortlist (top 5) of matching tools with descriptions. This is read-only and does not change visibility.
3. The model calls `load_tools` with the exact names it wants, then those tools are enabled and a `notifications/tools/list_changed` fires.
4. The next `tools/list` includes the loaded tools, and the model calls them.

The loaded set is persisted in Redis keyed by `Mcp-Session-Id` (60-minute TTL, matching the MCP session idle window), so the stateless OAuth reconstitute path re-enables the same tools on a rebuilt server instance without the model re-calling `load_tools`. Leaving discovery off exposes every member tool flat.

Discovery is also reachable **per-grant**, not only per-gateway: an api*key with `tool_exposure='discovery'` puts \_any* otherwise-flat endpoint it reaches behind the same handshake (see [Tool exposure](#caller-scoped-api-keys-collections--capabilities) above). The server-forced surface (gateway `discoveryConfig`, the `management` template) takes precedence when present.

Source: `src/lib/mcp/discovery.ts`, `src/lib/mcp/tool-registry.ts`, `src/lib/auth/api-keys.ts` (`resolveApiKeyCeiling.toolExposure`), schema columns `mcp_server.members` / `mcp_server.discovery_config` / `api_key.tool_exposure`.

## Code mode

Discovery is one of three **tool-exposure** modes a gateway chooses (the
selector replaces the old discovery toggle). The third, **code mode**, exposes
`search_docs` + `run_code` instead of listing tools: the model reads members'
TypeScript signatures and writes a short JavaScript program that orchestrates
them in one call. Best for large, fine-grained gateways where many round trips
hurt. Stored as `discovery_config.mode = "code"`. See [Code mode](./codemode.md).

## The `ask_user` tool

`ask_user` is an optional tool on the `knowledge` template (toggle: **Enable "Ask the user"**) that lets the model **ask the user a multiple-choice question** when it needs their input to proceed (to disambiguate a request, confirm an action, or have them choose among options) instead of guessing.

- **Input**: `question` (≤500 chars), `options` (2 to 8 `{ label, value, description? }`), `allowOther` (default `true`, shows a free-text field), and a `selected` field used when the MCP Apps card re-invokes with the user's pick.
- **Rendering**: the tool picks the best surface per client at call time:
  1. **MCP elicitation** (preferred, core spec). When the client declared the `elicitation` capability at `initialize`, the tool sends an `elicitation/create` request (form mode: the options become a titled single-select, plus an optional free-text field) and the client renders a native form. `accept` returns the pick, `decline` / `cancel` come back as a short status line the model acts on. Over HTTP this requires the session to run in **SSE response mode**, which the route enables automatically for elicitation-capable clients (see below).
  2. **MCP Apps card**. Hosts that support the Apps extension render the interactive card (`ui://knowledge/ask_user`) of option buttons plus an optional "Other" input. On click the tool re-invokes with `selected` set and shows a confirmed "Du valde: …" state. The card carries the live wire name, so a renamed or namespace-prefixed (`prefix__ask_user`) tool still re-invokes correctly.
  3. **Plain text**: any other host reads the question + options as a text list.
- **HTTP transport note**: a server→client elicitation roundtrip cannot traverse a JSON-response POST, so the route flips a session to SSE response mode **only** when the client declared `elicitation` at `initialize`. Non-eliciting clients keep the unchanged JSON behavior. The **OAuth** path (stateless reconstitute) cannot hold a pending roundtrip, so OAuth clients always get the card / text fallback.
- **No backend dependency**: the model supplies all content. The toggle only controls whether the tool is materialized.

Source: `src/lib/mcp/tools/ask-user.ts`, `src/mcp-apps/ask-user/view.ts`, `src/app/mcp/[slug]/route.ts`.

## Playground & chat preview

Each server's detail page has a **playground** for verifying tools before a client ever connects, in two complementary forms:

- **Per-tool inspector** (the tool surface): pick a tool, hand-fill its arguments, and read back the raw MCP response. Deterministic and free. Use it for _"does this tool return the right rows for these exact arguments?"_, debugging retrieval, file ingestion, or SQL table queries.
- **Chat preview**: a floating chat widget launched from the bottom-right chat bubble, styled like a deployed website chatbot. Pick a completion model and ask a natural question. The model **discovers and calls the server's tools itself** and synthesizes an answer, exactly how a chat host (e.g. a downstream assistant) would drive the server. This is the only way to validate the **tool descriptions** (the model chooses tools from those descriptions) and the end-to-end answer quality. Each tool call is shown as a collapsible step (title, input, output). Minimizing the widget preserves the conversation. On a **gateway** with discovery enabled, the chat runs the real handshake. The model first sees only `search_tools` / `load_tools`, calls them (visible as steps), and the loaded member tools become callable, so the discovery flow itself is testable end-to-end. (The per-tool **Test** dialog instead flattens discovery, exposing every member tool directly for one-off calls.)

The chat composer has an **attach-file** button. Attaching stages the bytes through the generic `/api/uploads` tier (no ingestion) and hands the resulting temp URL to the model, which then ingests it with the server's own ingest tool before answering. The chat never ingests server-side. This is the same upload-then-model-ingests flow a real MCP host uses. The per-tool **Temp uploads** panel does the manual version of it.

Both modes run through the **same in-memory MCP transport** as production tool code (`caller: null`, no bearer), so behaviour matches the wire. The chat shares the page's session id, so files ingested via the staging/files panels are reachable from the chat too. Chat token usage is recorded to `usage_event` under phase `mcp-chat-synth`, attributed to the server.

Source: `src/app/api/mcp-playground/chat/route.ts`, `src/lib/mcp/chat/mcp-tools-adapter.ts`, `src/lib/mcp/tools/playground-mcp-client.ts`, `src/app/[locale]/(app)/mcp-servers/[slug]/_components/playground-chat-launcher.tsx` + `…/playground-chat-panel.tsx`.

## Auth, bearers, and rotation

Each template-backed and gateway server has its own auth mode (`api_key` | `oauth` | `none`). API keys and operator sessions are **not** valid for `/mcp/{slug}`. Only a per-server bearer or an OAuth token is. Rotate a lost bearer with `POST /api/mcp-servers/{id}/rotate-bearer`. See [Integrations](./integrations.md) and [OAuth setup](./oauth.md) for the full model.

## Caller-scoped API keys (collections + capabilities)

An `api_key` is more than an on/off grant for an `api_key`-mode server. Beyond the **server axis** (`all` vs restricted to specific MCP servers), a key carries two independent **caller-scope** axes that only ever _narrow_ what a single shared server exposes, so one gateway server backs many consumers (e.g. one Eneo assistant per key) without server-per-scope proliferation:

- **Collections**: a collection-id ceiling. When set, every retrieval tool's configured collections are intersected with it at the per-request build, and a retrieval tool clamped to zero reachable collections is dropped. Absent ⇒ all collections.
- **Capabilities**: a set of all-or-nothing tool **bundles**. Absent ⇒ all capabilities. The bundles (defined in `src/lib/mcp/tools/capabilities.ts`):
  - `knowledge`: `search_knowledge`, `browse_documents`, `get_document`, `list_recent_changes`
  - `deep_retrieve`: `deep_retrieve` · `overview`: `overview`
  - `file_workbench`: the **whole** intake→qa→summarize→list→delete→table→transcribe cluster (granting it grants upload, and you can't get `qa` without `ingest`)
  - `feeds`: `search_feeds` · `eservices`: `search_eservices`
  - `grounding` and `ask_user` are always-on (ungated). `management_op` / `openwebui_model_op` are separate privileged surfaces, not part of a knowledge gateway's capability set.

Both axes are enforced once, at the per-request server build (`createMcpServerInstance`), so the MCP wire **and** the OpenAPI projection inherit them: disallowed tools are never registered, so `tools/list`, `tools/call`, and the REST surface all reject them automatically. Today's unscoped keys are unaffected (both axes absent ⇒ unrestricted).

**Tool exposure (per-grant).** A third, non-narrowing axis: `tool_exposure` decides how the grant's resolved tools are _presented_, a per-client compatibility property (a grant maps 1:1 to an integration):

- `flat` (default): every resolved tool is listed up front. Broadest client compatibility.
- `discovery`: the endpoint exposes only `search_tools` + `load_tools` and the model loads tools on demand (the [progressive discovery](#progressive-tool-discovery) handshake). Useful when a grant resolves to a large surface and the client supports `notifications/tools/list_changed`.
- `code`: the endpoint exposes `search_docs` + `run_code` instead, so the model orchestrates the resolved tools by writing sandboxed JS (the [code-mode](./codemode.md) engine). The most token-efficient surface for a large tool set, for clients able to drive it.

A server/template that intrinsically forces a managed surface (the `management` template) still wins. The grant toggle only _changes_ the exposure of an otherwise-flat endpoint. It cannot turn a forced surface off. Set it from the `/api-keys` UI (Tool exposure radio, alongside Collections + Capabilities) or via the management `create_api_key` / `set_api_key_scope` ops (`toolExposure` field).

**Where the universe lives.** The server (gateway) holds the capability _universe_ + infra (model bindings, file TTLs, the `types` ceiling, auth mode, addressable URL) and its collection list is the _ceiling_. The key is the _selection_ within it. You mint a **key** per consumer, never a server. Servers still multiply only on bounded infra axes (a different embedding model, a different auth mode).

**Creator-ceiling attenuation.** When the credential _minting_ a key is itself a scoped api-key (the management-MCP path), the new/edited child scope must be ⊆ the minting key's own collection + capability ceiling. A scoped key can never mint a broader one. Operators (UI) and unscoped/admin keys are unrestricted. This lets a consumer (e.g. Eneo) hold a per-group credential that bounds what an assistant-creator is allowed to grant. Ladan enforces it, not only the consumer's UI.

Mint and edit these from the `/api-keys` UI (Collections + Capabilities pickers, with a per-key scope summary chip), or programmatically via the management MCP `create_api_key` / `set_api_key_scope` ops (`collections` + `capabilities` fields).

Source: `src/lib/mcp/tools/capabilities.ts`, `src/lib/auth/api-keys.ts` (`resolveApiKeyCeiling`), `src/lib/mcp/server.ts` (capability filter), `src/lib/mcp/templates/materialize.ts` + `src/lib/mcp/tool-registry.ts` (collection clamp), `src/lib/mcp/discovery.ts` (per-grant tool exposure), `src/lib/commands/api-keys.ts` (attenuation).

## OpenAPI tool-server projection

The same server is also exposed as an **OpenAPI tool server**, the surface OpenWebUI (and any OpenAPI tool-server host) consumes. It is a second _protocol projection_ of the same `mcp_server` row, not a separate object: tools are still composed only via MCP. OpenAPI renders an already-assembled toolset over REST. Two routes appear automatically:

- `GET /mcp/{slug}/openapi.json`: an **OpenAPI 3.1** document, one `POST /tools/{name}` operation per projected tool. Each operation's request body is the tool's JSON Schema (the MCP SDK already emits 2020-12, which 3.1 embeds directly). The response is the MCP `CallToolResult` as JSON (`content` / `structuredContent` / `isError`).
- `POST /mcp/{slug}/tools/{name}`: runs the tool through the same in-process path the MCP wire uses and returns that JSON. Every call writes an `mcp.tool.call` audit row (`params.transport = "openapi"`), same action as the wire.

**Which servers project.** Only `api_key` and `none` servers. `api_key` maps 1:1 onto OpenWebUI's bearer field. Paste a Ladan API key with access to the server. `oauth` servers are **not** projected (OpenWebUI's OpenAPI tool servers can't drive an authorization-code flow). Both routes return `404`. The OpenAPI URL is shown on the server detail page for projected servers. See [Add Ladan to OpenWebUI](./openwebui.md).

**Tool projection classes (`restProjectionForKind`).** Each tool kind is one of:

- **`stateless`**: pure request/response (`search_knowledge`, `grounding`, browse/get, recent changes, e-services, feeds). Projects on any `api_key`/`none` server.
- **`session`**: file-workbench (`ingest_urls`, `qa`, `summarize`, `list_files`, `delete_file`, table tools). A stateful multi-call flow keyed on a session id. **Projects on `api_key` servers only**, with the session derived from OpenWebUI's per-chat `X-Session-Id` header, **namespaced by the api key** (`sha256(apiKeyId:X-Session-Id)`) so one caller's chat can't reach another's files. A session tool called with no `X-Session-Id` returns `400`. `none` servers omit session tools entirely. File entry is **URL-based** (`ingest_urls` over a URL staged via `/api/uploads`). OpenWebUI does not forward chat-attached files to tool servers (see [Add Ladan to OpenWebUI → Working with files](./openwebui.md#working-with-files)).
- **`excluded`**: never projected. `ask_user` (needs elicitation, and OpenWebUI restricts interactive prompts to native Python tools), `management_op` (the privileged control plane), and, as a revisitable curation choice, `deep_retrieve` / `overview` (heavy multi-hop loops that emit `notifications/progress`).

Gateways flatten to their full member tool list (no progressive `load_tools` / code-mode over REST).

**Browser-side calls.** OpenWebUI calls user-configured tool servers from the browser, so Ladan's CORS allow-lists `X-Session-Id` (and `Authorization`) and the host must be browser-reachable.

**Security posture.** Going OpenAPI moves the server out from behind a host's admin gate. Ladan's per-key authz (`api_key` scoping via `api_key_mcp_server`) becomes the access-control boundary, not defense-in-depth.

Source: `src/app/mcp/[slug]/openapi.json/route.ts`, `src/app/mcp/[slug]/tools/[toolName]/route.ts`, `src/lib/mcp/rest-projection.ts`, `src/lib/openapi/mcp-tool-spec.ts`, `src/lib/mcp/tools/tool-metadata.ts` (`restProjectionForKind`).
