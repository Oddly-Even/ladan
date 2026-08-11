# MCP servers

Ladan publishes knowledge to AI clients as **MCP servers**. Each one is a standards-compliant Streamable HTTP endpoint at `/mcp/{slug}`. This page covers how endpoints and grants split responsibility (the mental model), how endpoints come to exist (every collection pairs its own knowledge endpoint, and operators build more from templates), the built-in templates, progressive tool discovery, and the optional `ask_user` tool.

For the retrieval strategies the knowledge tools implement, see [RAG retrieval modes](./rag-retrieval-modes.md). For how callers authenticate, see [Integrations and authentication model](./integrations.md) and [OAuth setup](./oauth.md).

## Servers, keys, and scope (the mental model)

Two objects, two jobs. Keep them distinct:

- A **server** (`mcp_server`) is a **universe + infra + an addressable endpoint**. It owns what is a _deployment_ concern: the `/mcp/{slug}` URL, the auth mode (`api_key` | `oauth` | `none`), the template that fixes _which tool kinds are even possible_, the model bindings (embedding for intake, completion for deep_retrieve/overview, rerank), file TTLs + per-session caps, the `types` ceiling, and the explicit collection set the tools run over (a template parameter, free to span embedding models: search resolves each collection's model at query time). Servers no longer multiply per use-case, only on bounded **infra** axes (a different collection grouping, a different auth mode, a genuinely different profile). A handful, not one-per-assistant.
- An **api_key** (an Access grant) is the **selection within that universe**. It carries the _per-consumer_ scope: the surfaces where the bearer is valid (`mcp` / `rest`), which collections, and which capability bundles. It only ever **narrows**. You mint a grant per consumer (e.g. one per Eneo / OpenWebUI assistant), never a server. There is **no server axis**: any `api_key`-mode endpoint accepts any grant whose surfaces include `mcp`, and what the caller sees there is the endpoint's universe intersected with the grant's own ceiling. See [Access model](./access-model.md).

**In the operator UI these two objects are labeled to match their roles.** The server surface is **Endpoints** (`/mcp-servers`, under _Access_), an infra mount point that mostly manages itself (collections pair their own endpoint at creation) and that you build by hand only for a new collection grouping or auth mode. The key surface is **Access** (`/api-keys`, under _Access_), the day-to-day per-integration grant you create to give an assistant/agent/OpenWebUI scoped access. The Access detail's **Connect** panel shows the endpoint URL(s) a grant reaches together with its one-time bearer. An Endpoint's **Grants using this endpoint** panel shows the reverse (`none`/`oauth` endpoints show an explainer there instead, since they are not governed by grants).

**The ceiling chain.** Scope composes top-down, each layer a subset of the one above:

```
deployment
  ⊇ minting credential   (the creator ceiling: what an assistant-creator may even grant)
    ⊇ assistant key      (collections + capabilities baked into the key)
      ⊇ per-request selection   (a future axis: Mode B / OWUI per-user)
```

Ladan enforces each `⊆` at the right point: the **creator ceiling at mint time** (attenuation: a scoped key can't mint a broader one) and the **assistant key at the per-request server build** (tool filter + collection clamp), so the MCP wire and the OpenAPI projection inherit it identically. This is defense-in-depth. The gate is Ladan's, not only the consumer's UI.

**Ladan models no "assistant".** The assistant↔key mapping lives in the consumer (Eneo holds it). Ladan ships **one generic primitive** (the per-key scope), and the consumer composes "assistants" on top of it.

**Two credential modes at invocation** (the ceiling _source_ swaps, but the enforcement clamp is identical):

- **Mode A: assistant credential (shipped).** The consumer calls with the assistant's scoped key. Every caller gets the scope the creator defined. The human caller is audit-only, not a scope input.
- **Mode B: caller-delegated / on-behalf-of (Phase 2, not yet built).** The consumer forwards the end-user's identity. Effective scope = caller entitlements ∩ assistant scope. Same assistant, different knowledge per caller. It drives both Eneo on-behalf-of and OpenWebUI per-user visibility, and layers onto the _same_ clamp as a third ceiling source, with no new enforcement point.

For the operator "how" (the pickers, the capability bundles, and the enforcement files), see [Caller-scoped API keys](#caller-scoped-api-keys-collections--capabilities) below.

Source: `src/lib/auth/api-keys.ts` (`resolveApiKeyCeiling`), `src/lib/mcp/server.ts` (capability filter + collection clamp), `src/lib/mcp/tools/capabilities.ts` (bundles), `src/lib/commands/api-keys.ts` (mint-time attenuation).

## How endpoints come to exist

Every endpoint is **template-backed**: a template (knowledge, file-workbench, …) plus the operator's `parameterValues` fully determine the tool surface. Collections are explicit parameters. There is no implicit membership and no per-model endpoint. Freeform servers (per-row tool tables) no longer exist.

### Configured endpoints are hand-made

Creating a Collection mints **no** MCP endpoint. Endpoints are a specialist surface an operator builds deliberately.

The endpoint an integration installs is derived instead: a published service channel serves `/mcp/runtime/{channelRef}`, whose tool surface comes from the channel's grant. One service, one URL, however many knowledge spaces it spans. See [Runtime endpoints](runtime-endpoint.md).

What still lives at `/mcp/{slug}`:

- **`/mcp/management`**, the privileged control plane. Deployment infrastructure, reached on the capability axis rather than a collection ceiling. Together with `/mcp/grounding` it is a **code-registered system mount** (`src/lib/mcp/system-mounts.ts`): no `mcp_server` row, no template configuration. The grounding tool's operator-editable values (organization name, timezone, language, extra context) live in the instance settings and are edited under Inställningar; the mount slugs are reserved at endpoint-mint time.
- **`none`-auth endpoints**, fully open anonymous surfaces that need no grant at all.
- Any **hand-made `api_key` endpoint** you build for a case the service model does not cover. It exposes exactly the collections its parameters name, and a grant's [collection + capability ceiling](#caller-scoped-api-keys-collections--capabilities) narrows further per consumer.

Deleting a Collection no longer deletes any endpoint. A configured endpoint whose collection is gone simply materializes no collection-bearing tools.

`runtime` is a reserved slug: the mint path refuses it so a configured endpoint can never shadow the runtime route.

Source: `src/lib/mcp/provisioning.ts`, `src/lib/providers/collections.ts`, `src/lib/runtime/`.

### Operator-built endpoints

Create one from **Endpoints → New endpoint**: pick a template, name it, choose an auth mode, and fill the template's parameters (which tools to expose and the model each uses, including the synthesis / judge / rerank / groundedness models and the groundedness sampling rate). Edit those same parameters later from the endpoint detail page's **Configuration** card. Both share one form and run through the resolve-defaults then validate pipeline, so a blank model falls back to its deployment default and a required-but-missing field fails the save with the exact path. The same parameters are also settable over the management MCP for scripted setup.

Source: `src/app/[locale]/(app)/mcp-servers/_components/template-parameter-form.tsx` (the shared form), `src/app/[locale]/(app)/mcp-servers/_components/new-endpoint-dialog.tsx`, `src/app/[locale]/(app)/mcp-servers/[slug]/_components/endpoint-config-card.tsx`, `src/app/actions/mcp-templates.ts` (`createServerFromTemplateAction` / `updateServerParametersAction`).

## Templates

A template defines a parameter form and the set of tools a server exposes. The built-ins:

| Template (`id`)       | Name                                  | Tools exposed                                                                                                                                                       |
| --------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `knowledge`           | Knowledge search                      | `search_knowledge`, `what_i_can_help_with`, optional `deep_retrieve`, `overview`, `browse_documents`, `get_document`, `ask_user`                                    |
| `file-workbench`      | File workbench                        | `ingest_urls`, `qa`, `summarize`, `list_files`, `delete_file`                                                                                                       |
| `audio-transcription` | Audio transcription                   | `ingest_audiofiles`, `transcribe`, `get_transcript`, `audio_metadata`, `list_files`, `qa`, `summarize`                                                              |
| `grounding`           | Chat grounding                        | `get_chat_grounding`                                                                                                                                                |
| `open-eplatform`      | Municipal e-services (Open ePlatform) | `search_eservices`                                                                                                                                                  |
| `feeds`               | RSS/Atom feeds                        | `search_feeds`                                                                                                                                                      |
| `dataportal`          | Sveriges dataportal                   | `search_dataportal`, `get_dataportal_dataset`, `find_dataportal_organisations`                                                                                      |
| `management`          | Management (admin control plane)      | ~180 operator tools behind discovery (`list_collections`, `create_api_key`, …)                                                                                      |
| `openwebui-models`    | OpenWebUI model admin (integration)   | model ops (`list_models`, `get_model`, `update_model`, `create_model`, `toggle_model`, `delete_model`, …) + prompt and banner ops (see [OpenWebUI](./openwebui.md)) |

- **`knowledge`**: semantic search over a set of Collections, which are free to span embedding models (search embeds the query once per model and fuses the rankings, see [RAG retrieval modes](./rag-retrieval-modes.md)). It optionally **accepts file uploads** too (`enable_file_upload` adds `ingest_urls`/`qa`/`summarize` over ad-hoc files, blended with the server's collections). Toggle **Expose search_feeds** to add the feed tool alongside `search_knowledge` for a mixed Collection. Toggle **Expose browse_documents** / **Expose get_document** to add metadata enumeration (list / count / page documents) and exact full-document fetch. This is the non-ranking surface for "list all documents about X", "how many mention Y", and "open this one in full" (see [RAG retrieval modes](./rag-retrieval-modes.md#specialized-browse_documents-and-get_document)). Toggle **Expose overview** (with a synthesis model) to add a tool that returns a finished, cited "lägesbild" synthesized across many sources (see [Overview](./rag-retrieval-modes.md#overview-corpus-synthesis)). The template also always emits **`what_i_can_help_with`** (kind `describe_scope`): the assistant's self-description, answering "vad kan du hjälpa mig med?" with the reachable knowledge spaces — each one's operator-authored audience description and example questions (edited on the collection page) plus document count, content-type mix, and freshness. For a space that holds **tabular datasets** it also profiles what each dataset's key columns actually cover — distinct values for low-cardinality columns (which municipalities, which KPIs) and a min–max range for numeric/temporal columns (which years) — so the assistant can state "I have Kolada data for Upplands Väsby (0114), KPI N00925, 2000–2025" up front instead of asking a question the data can't resolve. The profile is computed on demand with a bounded set of DuckDB aggregates over each dataset (capped per dataset and per call); the cheaper metadata-only path the provisioning fingerprint uses stays query-free. It is the discovery front door for end users, so it has no toggle and no capability gate; it only ever describes collections the caller can already search. `Source:` [`src/lib/mcp/tools/describe-scope.ts`](../src/lib/mcp/tools/describe-scope.ts).
- **`file-workbench`**: ad-hoc file Q&A and summarization for chat-style hosts. See [File uploads and file-workbench](./file-workbench.md).
- **`audio-transcription`**: upload audio in chat, transcribe with timestamps, then ask questions. See [Audio transcription](./audio-transcription.md).
- **`grounding`**: `get_chat_grounding` returns today's date plus operator-configured organization context (name, language, timezone, free-form extras), so a chat LLM answers date- and org-sensitive questions correctly. No retrieval, no model required.
- **`open-eplatform`**: `search_eservices` over an Open ePlatform municipal e-service Collection, returning structured service records.
- **`feeds`**: `search_feeds` over a Collection of RSS/Atom feed sources: topical search plus a recency listing (latest first) with publish-date and category filters, returning structured per-entry records. Setup either creates a `crawlType=feed` source from a feed URL (or a page that autodiscovers one), or, when reusing a collection that already holds feed sources, binds to it with no URL needed. See [Feeds](./crawling.md#feeds-rssatom).
- **`dataportal`**: live lookups against Sveriges dataportal's open EntryStore registry, no collections: search with the portal's full filter set, facet counts, and pagination, fetch one entry's full DCAT metadata, and look up publisher organisations. An optional org-number parameter pins every search to one publisher (and drops the organisation lookup). See [DCAT](./dcat.md#the-dataportal-mcp-template).
- **`management`**: the operator control plane over MCP: ~180 tools covering anything the admin UI does (manage collections, sources, MCP servers, API keys, providers/models, users, evaluations, files). Admin-only, behind progressive discovery, with elicitation-gated destructive actions. Reachable only by a grant whose capability scope literally lists `management` (an explicit-only capability, never covered by an unscoped grant). Treat such a grant like a root credential. See [Management MCP server](./management-mcp.md).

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

**The embedding model follows the collections.** The uploaded-file embedding model is **derived from the server's collections whenever it has any**, so a file lands in the same vector space as the corpus it blends with. `knowledge` (always has collections) never asks for it. `file-workbench`/`audio` derive it from pinned collections and only ask when there are none. When the pinned collections span embedding models (legal: search groups them by model at query time), there is no single model to inherit, so uploads fall back to the deployment-default embedding model (`deriveFromCollections` flag + `deriveCollectionBoundModels`). Audio acceptance is likewise derived: a server accepts audio only when its intake tool carries a transcription model. Template-materialized tool names are checked for uniqueness at save time, so two file-capable features in one server can't collide.

**Omitted models fall back to the deployment default.** Each model kind has a deployment-wide **default** set under Providers (the first model registered of a kind auto-becomes its default, and an operator moves the default with the star toggle). When a template's `embedding`, `completion`, or `transcription` model parameter is left blank at provision/edit, it is back-filled from that default, so an operator (or an upstream integration provisioning over the REST/MCP API) need not repeat the model id on every server. This resolution runs server-side on **every** entry path (operator UI create/edit, REST `POST /api/mcp-servers`), so the surfaces never drift. A parameter hidden behind an off toggle is not filled, and an explicit pick always wins. **Rerank is deliberately excluded**. A blank reranker means "plain dense ranking", so it is never auto-enabled. The operator must pick a rerank model explicitly. If a required model is blank _and_ no default of that kind is configured, save fails with the exact missing-field path.

Source: `src/lib/mcp/tools/capabilities.ts`, `src/mcp-templates/shared/file-tools.ts`, `src/lib/mcp/templates/collection-derived-models.ts`, `src/lib/mcp/provisioning.ts` (`resolveTemplateParameterValues`, `fillModelDefaults`), `src/lib/files/mcp-upload.ts`.

### Multiple upload-capable servers on one client

Tool names are **not** namespaced across separate server connections. That is the MCP host's job, not Ladan's. So a client connected to two upload-capable servers sees two `ingest_urls` (and two `qa`, `summarize`, …). Three things keep the model from confusing them:

- **Auto-scoped descriptions.** Ladan appends a deterministic, server-specific suffix to each server's `ingest_urls` / `qa` / `summarize` description, naming the server (and the collections it answers over, when any) and reminding the model that _a file is only visible to the server it was ingested on, so ingest and the follow-up qa/summarize must stay on the same server._ Two otherwise-identical ingest tools therefore read differently with zero operator effort. The suffix is dropped when an operator sets an explicit description override (the override is then the whole description).
- **A server-bound `file_id`.** A `file_id` is scoped to its `(server, session)`. Calling `qa` on the wrong server returns a corrective error that names _this_ server and tells the model to re-ingest here or call qa on the server where it ingested. It stays opaque about whether the id exists elsewhere.
- **Operator levers.** Every file-capable template's tool descriptions are operator-editable (generate or hand-write copy on the server's detail page) on top of the auto suffix.

Source: `src/lib/mcp/templates/materialize.ts` (`buildServerScopeSuffix`), `src/lib/mcp/tools/session-files/authorize.ts`.

### Corpus-scoped retrieval descriptions

The retrieval tools (`search_knowledge`, `deep_retrieve`, `overview`, `research`, `browse_documents`, `list_recent_changes`, `list_datasets`) get their own deterministic suffix naming the collections in scope and, when set, each collection's **audience description** — e.g. _(Searches the "Bygglov" collection. Bygglov: Svar på frågor om bygglov och detaljplaner.)_. This is the model's tool-**selection** signal: without it, a generic "semantic search" description gives the model no way to tell that a content question is answerable here. The suffix is capped (~400 chars), clipped per collection, and dropped under an operator description override. Richer scope data (example questions, freshness, document counts) stays in the `what_i_can_help_with` tool — descriptions carry only enough to pick the right tool. Editing a collection's name or audience description takes effect on the next server build (the resolution cache is flushed on update).

Source: `src/lib/mcp/templates/materialize.ts` (`buildCorpusScopeSuffix`), `src/lib/providers/collections.ts` (`updateCollection`).

### Tool call flow preview

Every tool card on a server's detail page has a **View flow** button. It opens a modal (focused on that tool, with a sidebar to switch between the server's other tools) that renders the tool's call flow as a top-to-bottom node timeline: a single-call tool reads `request → execute → response`, while the multi-hop graphs expand into their real internal phases (`deep_retrieve`: analyze → retrieve → grade, looping back to retrieve until sufficient → assemble, and `overview`: retrieve → map → reduce). It is a **conceptual preview** derived from the graph definitions, not a recorded call. The node shape carries a stable per-step `id` that lets a future iteration overlay real per-call input/output and status. `tool-flow-spec.ts` holds structure only (ids, node types, loop edges, message keys). The step titles and descriptions are localized chrome in `McpServers.toolFlow` (sv + en).

Source: `src/lib/mcp/tools/tool-flow-spec.ts`, `src/app/[locale]/(app)/mcp-servers/[slug]/_components/tool-flow-dialog.tsx` + `…/tool-flow-provider.tsx`, `src/messages/{sv,en}.json` (`McpServers.toolFlow`).

## Tool titles localize to the deployment locale

A tool's **title** (the human-readable display label a host/LLM shows, distinct from the wire `name`) is rendered in the deployment's default locale, set by `MCP_DEFAULT_LOCALE` (`sv` | `en`, default `sv`). E.g. `ask_user` reads "Fråga användaren om mer information" on a Swedish deployment and "Ask the user a multiple-choice question" on an English one. This covers **titles only** (tool **descriptions** stay English, the primary tool-selection signal the LLM reads) and is independent of the operator-UI language. An explicitly-set title (a template that names the title, or a future per-server override) wins over the localized default. The catalog lives in `src/lib/mcp/i18n/tool-titles.ts`. Add a Swedish title there when introducing a new tool kind.

Source: `src/lib/mcp/i18n/tool-titles.ts`, `src/lib/config.ts` (`MCP_DEFAULT_LOCALE`).

## Server description

Every server carries an optional **operator-facing description** (`mcp_server.description`), a free-text summary of what the server is for. It is purely admin-UI chrome: shown on the server list card and detail page, and folded into the list search box so operators filter a crowded deployment by purpose, not only by name. It is **never sent over the `/mcp/{slug}` wire**. The MCP `initialize` response is left to `serverInfo` (name/version), and operator chrome and LLM guidance stay separate.

The protocol's optional `instructions` field, by contrast, **is** populated, but from LLM guidance, not the operator description. At `initialize` Ladan returns a per-grant **assistant steering prompt** that tells the host model to USE the tools rather than answer from memory, with the modular add-ons (files, ask_user, discovery, …) selected from the tools the calling grant actually exposes. It is generated from the resolved, capability-filtered tool list (`src/lib/mcp/steering-prompt.ts`, injected in `src/lib/mcp/server.ts`), so it is specific to each grant and reflects the exposure mode. A code-mode exposure prepends its names-only tool index before the steering prompt. Hosts that fold `instructions` into their system prompt (the in-app playground does, as do many MCP clients) get this steering with no copy-paste. The same text is also offered as a copy-paste block on the grant and Eneo surfaces for hosts whose prompt can't be configured programmatically. `Source:` [`src/lib/mcp/steering-prompt.ts`](../src/lib/mcp/steering-prompt.ts), [`docs/consuming-servers.md`](./consuming-servers.md).

A **description assistant** drafts one on demand from the detail page: it gathers what the server exposes (template + materialized tools + collection/source context) and asks the deployment helper model for a short summary, pre-filling the editor with a word-level diff for the operator to review and commit. Unlike tool descriptions (English, LLM-facing), the draft is written in the operator's current UI locale, since it is human-facing. The assistant requires a helper completion model configured under Providers. Without one the generate action surfaces a "choose a helper model" error.

Source: `src/lib/ai-helpers/server-descriptions.ts`, `src/lib/ai-helpers/helper-completion.ts`, `src/app/[locale]/(app)/mcp-servers/[slug]/_components/server-description-actions.tsx`, schema column `mcp_server.description`.

## Progressive tool discovery

A large tool surface floods `tools/list`. **Progressive tool discovery** is Ladan's server-side mirror of the Tool Search Tool pattern:

1. `tools/list` initially returns only two meta-tools, **`search_tools`** and **`load_tools`**, plus any **pinned** tools a template declares (always visible).
2. The model calls `search_tools` with keywords and gets a BM25-ranked shortlist (top 5) of matching tools with descriptions. The top matches (up to 3) are **activated in place** — one hop less than search → load → call, which weak models reliably fail.
3. `load_tools` activates tools by exact name (the rest of a shortlist, or names known from a prior turn). Either activation path enables the tools and fires `notifications/tools/list_changed`.
4. The next `tools/list` includes the activated tools, and the model calls them. A query that matches nothing never dead-ends: the response carries a browsable view of the catalog — the full list for small servers, a per-group digest (management ops group by resource) for large ones.

The loaded set (auto-activated or explicitly loaded) is persisted in Redis keyed by `Mcp-Session-Id` (60-minute TTL, matching the MCP session idle window), so the stateless OAuth reconstitute path re-enables the same tools on a rebuilt server instance without the model re-calling `search_tools`.

Discovery is selected in two ways:

- **Template default.** A template declares discovery as its default surface (the `management` template, whose ~180 tools sit behind it, with two pinned orientation tools). The bare endpoint URL then serves discovery, and the `?tools=` param overrides it.
- **Client choice.** Any client puts any endpoint behind the handshake by connecting to `/mcp/{slug}?tools=discovery`. Template pins apply here too: the knowledge template pins `search_knowledge`, `what_i_can_help_with`, and `get_chat_grounding`, so the primary tools stay visible even behind discovery (see [Tool exposure](#caller-scoped-api-keys-collections--capabilities) below).

Source: `src/lib/mcp/exposure.ts` (`resolveExposureSettings`), `src/lib/mcp/discovery.ts`, `src/lib/mcp/tool-registry.ts`.

## Code mode

Discovery is one of three **tool-exposure** modes (`flat` / `discovery` / `code`), chosen by the client through the endpoint URL's `?tools=` param. The third, **code mode**, exposes
`search_docs` + `run_code` instead of listing tools: the model reads the tools'
TypeScript signatures and writes a short JavaScript program that orchestrates
them in one call. Best for large, fine-grained tool surfaces where many round trips
hurt. A client opts in by connecting to `/mcp/{slug}?tools=code`, or combines surfaces with `?tools=flat,code`. See [Code mode](./codemode.md).

## The `ask_user` tool

`ask_user` is an optional tool on the `knowledge` template (toggle: **Enable "Ask the user"**) that lets the model **ask the user a multiple-choice question** when it needs their input to proceed (to disambiguate a request, confirm an action, or have them choose among options) instead of guessing.

- **Input**: `question` (≤500 chars), `options` (1 to 8 `{ label, value, description? }` — a single option, with `allowOther` false, confirms the only valid value), `allowOther` (default `true`, shows a free-text field; set false when the options are the complete set of valid answers), and a `selected` field used when the MCP Apps card re-invokes with the user's pick.
- **Rendering**: the tool picks the best surface per client at call time:
  1. **MCP elicitation** (preferred, core spec). When the client declared the `elicitation` capability at `initialize`, the tool sends an `elicitation/create` request (form mode: the options become a titled single-select, plus an optional free-text field) and the client renders a native form. `accept` returns the pick, `decline` / `cancel` come back as a short status line the model acts on. Over HTTP this requires the session to run in **SSE response mode**, which the route enables automatically for elicitation-capable clients (see below).
  2. **MCP Apps card**. Hosts that support the Apps extension render the interactive card (`ui://knowledge/ask_user`) of option buttons plus an optional "Other" input. On click the tool re-invokes with `selected` set and shows a confirmed "Du valde: …" state. The card carries the live wire name, so a renamed or namespace-prefixed (`prefix__ask_user`) tool still re-invokes correctly.
  3. **Plain text**: any other host reads the question + options as a text list.
- **HTTP transport note**: a server→client elicitation roundtrip cannot traverse a JSON-response POST, so the route flips a session to SSE response mode **only** when the client declared `elicitation` at `initialize`. Non-eliciting clients keep the unchanged JSON behavior. The **OAuth** path (stateless reconstitute) cannot hold a pending roundtrip, so OAuth clients always get the card / text fallback.
- **No backend dependency**: the model supplies all content. The toggle only controls whether the tool is materialized.

Source: `src/lib/mcp/tools/ask-user.ts`, `src/mcp-apps/ask-user/view.ts`, `src/app/mcp/[slug]/route.ts`.

## Playground & chat preview

Each server's detail page has a **playground** ("Try in chat") for verifying tools before a client ever connects, in two complementary forms below. A scope selector picks who the playground impersonates: **Full access** (default) sees the endpoint's whole tool surface, or pick one of the grants that reach the endpoint to see exactly what that bearer sees — its collection and capability ceiling applied, the same clamp as the wire. The Access grant detail page hosts the mirror image (grant fixed, endpoint selected) through the **global assistant chat's impersonation mode** (see `docs/management-mcp.md`). The completion model is picked inside the chat panel itself.

- **Per-tool inspector** (the tool surface): pick a tool, hand-fill its arguments, and read back the raw MCP response. Deterministic and free. Use it for _"does this tool return the right rows for these exact arguments?"_, debugging retrieval, file ingestion, or SQL table queries.
- **Chat preview**: a floating chat widget launched from the bottom-right chat bubble, styled like a deployed website chatbot. Pick a completion model and ask a natural question. The model **discovers and calls the server's tools itself** and synthesizes an answer, exactly how a chat host (e.g. a downstream assistant) would drive the server. This is the only way to validate the **tool descriptions** (the model chooses tools from those descriptions) and the end-to-end answer quality. Each tool call is shown as a collapsible step (title, input, output). Minimizing the widget preserves the conversation. On an endpoint behind **discovery** (the `management` template), the chat runs the real handshake. The model first sees only `search_tools` / `load_tools`, calls them (visible as steps), and the loaded tools become callable, so the discovery flow itself is testable end-to-end. (The per-tool **Test** dialog instead flattens discovery, exposing every tool directly for one-off calls.)

The chat composer has an **attach-file** button. Attaching stages the bytes through the generic `/api/uploads` tier (no ingestion) and hands the resulting temp URL to the model, which then ingests it with the server's own ingest tool before answering. The chat never ingests server-side. This is the same upload-then-model-ingests flow a real MCP host uses. The per-tool **Temp uploads** panel does the manual version of it.

Both modes run through the **same in-memory MCP transport** as production tool code (`caller: null`, no bearer), so behaviour matches the wire. The chat shares the page's session id, so files ingested via the staging/files panels are reachable from the chat too. Chat token usage is recorded to `usage_event` under phase `mcp-chat-synth`, attributed to the server.

Source: `src/app/api/mcp-playground/chat/route.ts`, `src/lib/mcp/chat/mcp-tools-adapter.ts`, `src/lib/mcp/tools/playground-mcp-client.ts`, `src/app/[locale]/(app)/mcp-servers/[slug]/_components/mcp-server-playground-panel.tsx`, `src/app/[locale]/(app)/_components/playground-chat-launcher.tsx` + `…/playground-chat-panel.tsx`.

## Auth, bearers, and rotation

Each endpoint has its own auth mode (`api_key` | `oauth` | `none`). An `api_key`-mode endpoint accepts any grant whose surfaces include `mcp`. There is no per-endpoint bearer and no per-endpoint access list. Operator sessions are **never** valid for `/mcp/{slug}`. Rotate a lost grant bearer with `POST /api/api-keys/{id}/rotate` (or the Access page). See [Access model](./access-model.md), [Integrations](./integrations.md), and [OAuth setup](./oauth.md).

## Caller-scoped API keys (collections + capabilities)

A grant carries two independent **caller-scope** axes that only ever _narrow_ what a shared endpoint exposes, so one endpoint backs many consumers (e.g. one Eneo assistant per grant) without server-per-scope proliferation:

- **Collections**: a collection-id ceiling (`api_key_collection`). When set, every retrieval tool's configured collections are intersected with it at the per-request build, and a retrieval tool clamped to zero reachable collections is dropped. Absent ⇒ all collections.
- **Capabilities**: a set of all-or-nothing tool **bundles**. Absent (`null`) ⇒ all implicit retrieval bundles, never the explicit-only control planes. The bundles (defined in `src/lib/mcp/tools/capabilities.ts`):
  - `knowledge`: `search_knowledge`, `browse_documents`, `get_document`, `expand_context`, `list_recent_changes`
  - `deep_retrieve`: `deep_retrieve` · `overview`: `overview` · `deep_research`: `deep_research`
  - `file_workbench`: the intake→qa→summarize→list→delete→table cluster (granting it grants upload, and you can't get `qa` without `ingest`)
  - `audio`: `transcribe` + `get_transcript` + `transcription_status` + `audio_metadata`, plus the session-file plumbing (`ingest`, `list_files`, `delete_file`) and the `qa`/`summarize` analysis pair it shares with `file_workbench` — so an audio-only grant is self-sufficient (ingest → transcribe → get_transcript → qa over the transcript). Split out of `file_workbench` because `transcribe` starts a per-minute billed provider call — granting "files" must not silently grant metered speech-to-text. Shared kinds are ANY-OF: a grant holding both bundles sees one ingest tool, not two. The tabular tools stay `file_workbench`-only.
  - `ingest`: durable collection-scoped ingest (`ingest_documents`), distinct from the ephemeral `file_workbench` intake
  - `feeds`: `search_feeds` · `eservices`: `search_eservices` · `introspection`: `get_lineage`, `estimate_cost`
  - `management` and `openwebui_admin` are **explicit-only**: a grant reaches the `management_op` / `openwebui_op` control planes only when its capability array literally lists them. An unscoped grant never gets them.
  - `grounding`, `ask_user`, and `describe_scope` (`what_i_can_help_with`) are always-on (ungated) — the self-description only covers collections the grant already reaches, and every grant should be able to answer "what can you help with?".

Both axes are enforced once, at the per-request server build (`createMcpServerInstance`), so the MCP wire **and** the OpenAPI projection inherit them: disallowed tools are never registered, so `tools/list`, `tools/call`, and the REST surface all reject them automatically.

**Tool exposure (per-URL).** A third, non-narrowing axis: the `?tools=` query param on the endpoint URL decides how the resolved tools are _presented_. It is the client's connect-time choice, not a stored grant property, and works on every auth mode:

- `flat` (default): every resolved tool is listed up front. Broadest client compatibility.
- `discovery` (`?tools=discovery`): the endpoint exposes only `search_tools` + `load_tools` and the model loads tools on demand (the [progressive discovery](#progressive-tool-discovery) handshake). Useful when a grant resolves to a large surface and the client supports `notifications/tools/list_changed`.
- `code` (`?tools=code`): the endpoint exposes `search_docs` + `run_code` instead, so the model orchestrates the resolved tools by writing sandboxed JS (the [code-mode](./codemode.md) engine). The most token-efficient surface for a large tool set, for clients able to drive it.

Modes combine with a comma (`?tools=flat,code` serves both surfaces). The pair `flat,discovery` is rejected, and any invalid value is an HTTP 400 rather than a silent fallback. A template that declares discovery (the `management` template) makes it the bare-URL default, and the param overrides it. The endpoint detail page's Connect card lists the variant URLs with copy buttons.

**Where the universe lives.** The endpoint holds the capability _universe_ + infra (model bindings, file TTLs, the `types` ceiling, auth mode, addressable URL) and its collection set is the _ceiling_. The grant is the _selection_ within it. You mint a **grant** per consumer, never a server. Servers still multiply only on bounded infra axes (a different collection grouping, a different auth mode).

**Creator-ceiling attenuation.** When the credential _minting_ a key is itself a scoped api-key (the management-MCP path), the new/edited child scope must be ⊆ the minting key's own collection + capability ceiling. A scoped key can never mint a broader one. Operators (UI) and unscoped/admin keys are unrestricted. This lets a consumer (e.g. Eneo) hold a per-group credential that bounds what an assistant-creator is allowed to grant. Ladan enforces it, not only the consumer's UI.

Mint and edit these from the `/api-keys` UI (Collections + Capabilities pickers, with a per-key scope summary chip), or programmatically via the management MCP `create_api_key` / `set_api_key_scope` ops (`collections` + `capabilities` fields).

Source: `src/lib/mcp/tools/capabilities.ts`, `src/lib/auth/api-keys.ts` (`resolveApiKeyCeiling`), `src/lib/mcp/server.ts` (capability filter), `src/lib/mcp/templates/materialize.ts` + `src/lib/mcp/tool-registry.ts` (collection clamp), `src/lib/mcp/discovery.ts` (per-grant tool exposure), `src/lib/commands/api-keys.ts` (attenuation).

## OpenAPI tool-server projection

The same server is also exposed as an **OpenAPI tool server**, the surface OpenWebUI (and any OpenAPI tool-server host) consumes. It is a second _protocol projection_ of the same `mcp_server` row, not a separate object: tools are still composed only via MCP. OpenAPI renders an already-assembled toolset over REST. Two routes appear automatically:

- `GET /mcp/{slug}/openapi.json`: an **OpenAPI 3.1** document, one `POST /tools/{name}` operation per projected tool. Each operation's request body is the tool's JSON Schema (the MCP SDK already emits 2020-12, which 3.1 embeds directly). The response is `text/markdown`: the tool's `CallToolResult` flattened to its readable text (each `text` block and each `resource` block's embedded snippet, concatenated). Unlike the MCP wire, the `structuredContent` and `_meta` channels are dropped — OpenWebUI feeds the whole body straight back to the model and renders it in a raw inspector, so the duplicated structured blob is noise there and its citation metadata is inert (OpenWebUI does not render citations from OpenAPI tool servers).
- `POST /mcp/{slug}/tools/{name}`: runs the tool through the same in-process path the MCP wire uses and returns that Markdown. Every call writes an `mcp.tool.call` audit row (`params.transport = "openapi"`), same action as the wire.

**Which servers project.** Only `api_key` and `none` servers. `api_key` maps 1:1 onto OpenWebUI's bearer field. Paste a Ladan API key whose surfaces include `mcp`. `oauth` servers are **not** projected (OpenWebUI's OpenAPI tool servers can't drive an authorization-code flow). Both routes return `404`. The OpenAPI URL is shown on the server detail page for projected servers. See [Add Ladan to OpenWebUI](./openwebui.md).

**Tool projection classes (`restProjectionForKind`).** Each tool kind is one of:

- **`stateless`**: pure request/response (`search_knowledge`, `grounding`, browse/get, recent changes, e-services, feeds). Projects on any `api_key`/`none` server.
- **`session`**: file-workbench (`ingest_urls`, `qa`, `summarize`, `list_files`, `delete_file`, table tools). A stateful multi-call flow keyed on a session id. **Projects on `api_key` servers only**, with the session derived from OpenWebUI's per-chat `X-Session-Id` header, **namespaced by the api key** (`sha256(apiKeyId:X-Session-Id)`) so one caller's chat can't reach another's files. A session tool called with no `X-Session-Id` returns `400`. `none` servers omit session tools entirely. File entry is **URL-based** (`ingest_urls` over a URL staged via `/api/uploads`). OpenWebUI does not forward chat-attached files to tool servers (see [Add Ladan to OpenWebUI → Working with files](./openwebui.md#working-with-files)).
- **`excluded`**: never projected. `ask_user` (needs elicitation, and OpenWebUI restricts interactive prompts to native Python tools), `management_op` (the privileged control plane), and, as a revisitable curation choice, `deep_retrieve` / `overview` (heavy multi-hop loops that emit `notifications/progress`).

The projection flattens any discovery or code exposure to the full tool list (no progressive `load_tools` / `run_code` over REST).

**Browser-side calls.** OpenWebUI calls user-configured tool servers from the browser, so Ladan's CORS allow-lists `X-Session-Id` (and `Authorization`) and the host must be browser-reachable.

**Security posture.** Going OpenAPI moves the server out from behind a host's admin gate. Ladan's per-grant authz (surfaces plus the collection and capability ceilings) becomes the access-control boundary, not defense-in-depth.

Source: `src/app/mcp/[slug]/openapi.json/route.ts`, `src/app/mcp/[slug]/tools/[toolName]/route.ts`, `src/lib/mcp/rest-projection.ts`, `src/lib/openapi/mcp-tool-spec.ts`, `src/lib/mcp/tools/tool-metadata.ts` (`restProjectionForKind`).
