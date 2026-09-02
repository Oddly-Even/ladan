# Runtime endpoints

A published service channel serves its own MCP endpoint at `/mcp/runtime/{channelRef}`. The tool surface behind that URL is **derived at request time**, not configured. There is no endpoint row, no template, and no per-endpoint tool toggles — this is the only endpoint an integration installs.

The `/mcp/{slug}` family serves exactly the code-registered **system mounts**: `/mcp/management` (the control plane) and `/mcp/grounding` (the date/org grounding tool over the instance settings), plus the derived `/mcp/openwebui-admin/{connectionId}` surface. See [Management MCP](./management-mcp.md).

## Derivation chain

One request resolves through four steps:

```
channelRef  ->  service_channel  ->  api_key (grant)  ->  service policy  ->  tools
```

1. **`channelRef` to channel.** `service_channel.channel_ref` is an opaque, URL-safe token. It is not the row's uuid, so the URL leaks no internal identifier and a channel can be re-pointed without exposing key material.
2. **Channel to grant.** `service_channel.api_key_id` carries a global unique index, so a grant belongs to at most one channel and the channel to grant lookup is total.
3. **Grant to ceiling.** The grant owns the collection ceiling, the capability set, and any ABAC bindings. Authorization lives entirely on the grant. The endpoint itself performs no access check of its own.
4. **Ceiling to tools.** `runtimeToolResolver` materializes the full read cluster over the ceiling's collections through `buildToolDefinitions`, the one pipeline every surface shares. Capability filtering and read-only filtering happen downstream in `createMcpServerInstance`.

The consequence operators care about: a service with five knowledge spaces exposes **one** URL and **one** tool surface, regardless of how many embedding models those spaces span.

## The bearer must be the channel's own grant

On an `api_key` channel, the presented bearer has to resolve to `service_channel.api_key_id`. Any other valid grant is rejected with the same `invalid_token` response a garbage token gets, so the endpoint is not an oracle for which grants exist. A runtime URL is bound to one credential.

## Surface identity

`ToolContext.mcpServerId` is set to `service_channel.id`. That id is the surface identity everywhere downstream:

- `usage_event.mcp_server_id` (a soft reference, no foreign key) attributes serving cost to the channel.
- File-workbench storage keys are `mcp/{channelId}/{sessionId}/...` and `uploaded_file.mcp_server_id` holds the channel id, so uploads and ingest work on this surface.
- Discovery mode namespaces its per-session loaded-tool set in Redis under the same id.

The public completion chat keeps its all-zeros sentinel id, because that surface is read-only and stores nothing. The system mounts use stable, deployment-independent surface ids for the same attribution.

## Configuration is the service's

The models and retrieval settings the gated tools run on come from the channel's **service**: `resolveServiceRuntimePolicy` merges the service's overrides over the deployment defaults, and a service with no policy row resolves to exactly those defaults. See [Runtime policy](services.md#runtime-policy) for the fields and the three-state inheritance.

Any model may be absent. A deployment with no default completion model is a legitimate state (retrieval-only), and so is a service that turns one off. The surface degrades by omitting the tools that need it:

| Missing model       | Tools omitted                                                                         |
| ------------------- | ------------------------------------------------------------------------------------- |
| Completion          | `deep_retrieve`, `overview`, `research`, and `qa` / `summarize` over uploaded files   |
| Transcription       | `ingest_urls`'s audio intake and the transcript read tools                            |
| Embedding (default) | the whole ephemeral file workbench                                                    |
| Groundedness        | nothing omitted: `overview` / `research` / file `qa` run without groundedness scoring |
| Rerank              | nothing omitted: results ship in fused / graded order                                 |

"Missing" means the service's policy resolves nothing: never registered on the deployment, or `disabled` for this service. The two are the same to the surface and deliberately different to the operator (see the policy's three states).

A service cannot publish a channel whose declared behaviour needs a model its own policy resolves away: `publishServiceChannelCommand` refuses with `RUNTIME_PREREQ_MISSING` rather than shipping a surface missing the tools the service advertises.

The embedding model is the one axis that is NOT service policy. A collection's vectors are bound to its own model, and uploads embed with the deployment default; there is nothing coherent for a service to pin.

Corpus-free kinds do not depend on the collection set, so a collection-less service (dataportal, file workbench, audio) still serves its declared activity. `ask_user` and `get_chat_grounding` are emitted on every channel (capability-exempt; grounding reads the instance settings). `create_chart` (model-supplied chart rendering, see [MCP Apps](mcp-apps.md)) is also corpus-free but is emitted only when the service's `resultUi` policy is on, because it has no value on a host that cannot render the widget. The dataportal trio (`search_dataportal`, `get_dataportal_dataset`, `find_dataportal_organisations`) is emitted for every surface and dropped downstream from channels whose service does not declare the `dataportal` capability.

## Tool descriptions carry their scope

Tool names are **not** namespaced across separate server connections — that is the MCP host's job. Two mechanisms keep a model on the right surface with zero operator effort:

- **Corpus-scoped retrieval descriptions.** The retrieval tools (`search_knowledge`, `deep_retrieve`, `overview`, `research`, `browse_documents`, `list_recent_changes`, `list_datasets`) get a deterministic suffix naming the collections in scope and, when set, each collection's **audience description** — e.g. _(Searches the "Bygglov" collection. Bygglov: Svar på frågor om bygglov och detaljplaner.)_. This is the model's tool-**selection** signal. The suffix is capped (~400 chars) and clipped per collection. Richer scope data (example questions, freshness, document counts) stays in the `what_i_can_help_with` tool.
- **Channel-scoped file tools.** A client connected to two upload-capable channels sees two `ingest_urls` (and two `qa`, `summarize`, …). Each channel's file-tool descriptions carry a channel-specific suffix reminding the model that _a file is only visible to the channel it was ingested on_, and a `file_id` is scoped to its `(channel, session)` — calling `qa` on the wrong channel returns a corrective error that names _this_ channel without confirming whether the id exists elsewhere.

A tool's **title** (the human-readable display label, distinct from the wire `name`) is rendered in the deployment's default locale, set by `MCP_DEFAULT_LOCALE` (`sv` | `en`, default `sv`). Titles only — tool **descriptions** stay English, the primary tool-selection signal the LLM reads. The catalog lives in `src/lib/mcp/i18n/tool-titles.ts`; add a Swedish title there when introducing a new tool kind.

The MCP `initialize` response's `instructions` field carries a per-grant **assistant steering prompt** generated from the resolved, capability-filtered tool list — see [Consuming servers](./consuming-servers.md).

Source: `src/lib/mcp/templates/materialize.ts` (`buildCorpusScopeSuffix`, `buildServerScopeSuffix`), `src/lib/mcp/tools/session-files/authorize.ts`, `src/lib/mcp/i18n/tool-titles.ts`.

## Tool exposure (`?tools=`)

How the resolved tools are _presented_ is the client's connect-time choice, carried in the URL's `?tools=` param — not a stored property. Three modes:

- `flat` (default on channels): every resolved tool is listed up front. Broadest client compatibility.
- `discovery` (`?tools=discovery`): the surface exposes only `search_tools` + `load_tools` and the model loads tools on demand. The model calls `search_tools` with keywords and gets a BM25-ranked shortlist; the top matches are activated in place (one hop less than search → load → call, which weak models reliably fail). `load_tools` activates by exact name. Either path fires `notifications/tools/list_changed`. A no-match query returns a browsable catalog digest instead of a dead end. The loaded set persists in Redis keyed by `Mcp-Session-Id` (60-minute TTL), so the stateless reconstitute path re-enables the same tools on a rebuilt instance.
- `code` (`?tools=code`): the surface exposes `search_docs` + `run_code` instead — the model reads the tools' TypeScript signatures and orchestrates them by writing sandboxed JS. The most token-efficient surface for a large tool set. See [Code mode](./codemode.md).

Modes combine with a comma (`?tools=flat,code` serves both surfaces). The pair `flat,discovery` is rejected, and any invalid value is an HTTP 400 rather than a silent fallback. The `management` mount declares discovery as its bare-URL default (with `list_collections` + `list_services` pinned so a fresh session is not empty); the param overrides it.

Source: `src/lib/mcp/exposure.ts`, `src/lib/mcp/discovery.ts`, `src/lib/mcp/code-mode.ts`, `src/lib/mcp/system-mounts.ts`.

## The `ask_user` tool

`ask_user` is emitted on every channel (capability-exempt) and lets the model **ask the user a multiple-choice question** when it needs their input to proceed — disambiguate a request, confirm an action, or have them choose among options — instead of guessing.

- **Input**: `question` (≤500 chars), `options` (1 to 8 `{ label, value, description? }`), `allowOther` (default `true`, shows a free-text field), and a `selected` field used when the MCP Apps card re-invokes with the user's pick.
- **Rendering**: the tool picks the best surface per client at call time:
  1. **MCP elicitation** (preferred, core spec). When the client declared the `elicitation` capability at `initialize`, the tool sends an `elicitation/create` request and the client renders a native form. Over HTTP this requires the session to run in **SSE response mode**, which the route enables automatically for elicitation-capable clients.
  2. **MCP Apps card**: hosts that support the Apps extension render an interactive card of option buttons. The card carries the live wire name, so a namespace-prefixed tool still re-invokes correctly.
  3. **Plain text**: any other host reads the question + options as a text list.
- **HTTP transport note**: a server→client elicitation roundtrip cannot traverse a JSON-response POST, so the route flips a session to SSE response mode **only** when the client declared `elicitation` at `initialize`. The stateless SSO reconstitute path cannot hold a pending roundtrip, so those clients always get the card / text fallback.
- **No backend dependency**: the model supplies all content.

Source: `src/lib/mcp/tools/ask-user.ts`, `src/mcp-apps/ask-user/view.ts`, `src/lib/mcp/streamable-http-handler.ts`.

## Auth modes

A channel carries a `credential_mode`, set at publish time from the destination choice:

- **`api_key`**: the integration installs the channel's bearer. This mode also serves the REST/OpenAPI projection (below).
- **`enterprise_oauth`**: the destination brokers per-user tokens against Ladan's embedded authorization server. The channel URL is the OAuth audience. The channel's grant supplies the ceiling and the ABAC bindings, narrowed per verified identity. A nullable `service_channel.required_scopes` is tri-state: NULL inherits `OAUTH_DEFAULT_SCOPES`, an explicit empty array skips the scope check. See [Enterprise SSO](./oauth.md).
- **`none`**: an anonymous public channel (the `public_mcp` publish destination). No credential is required, and a presented bearer is ignored rather than validated, so the endpoint never acts as a token oracle. The channel's grant exists purely as the enforcement row supplying the ceiling: its bearer is never revealed, rotation is refused, and revoking it is the kill switch. Publishing is gated on every attached knowledge space's high-water sensitivity being `public` and on the service declaring no session-intake capability (`file_workbench`, `audio`, `ingest`). Serves the REST/OpenAPI projection, stateless-only.

`enterprise_oauth` channels return 404 on the REST projection paths: a per-user SSO surface must not be probeable with a static bearer.

## OpenAPI tool-server projection

A channel is also exposed as an **OpenAPI tool server**, the surface OpenWebUI (and any OpenAPI tool-server host) consumes. It is a second _protocol projection_ of the same channel, not a separate object. Two routes:

- `GET /mcp/runtime/{channelRef}/openapi.json`: an **OpenAPI 3.1** document, one `POST /tools/{name}` operation per projected tool. Each operation's request body is the tool's JSON Schema. The response is `text/markdown`: the tool's `CallToolResult` flattened to its readable text — the `structuredContent` and `_meta` channels are dropped (OpenWebUI feeds the whole body straight back to the model and renders no citations from OpenAPI tool servers).
- `POST /mcp/runtime/{channelRef}/tools/{name}`: runs the tool through the same in-process path the MCP wire uses. Every call writes an `mcp.tool.call` audit row (`params.transport = "openapi"`, `target_type = "service_channel"`).

**Which channels project.** `api_key` (bearer = the channel's grant) and `none` (anonymous, stateless-only). `enterprise_oauth` channels 404. The derived `/mcp/openwebui-admin/{connectionId}` surface projects the same way.

**Tool projection classes (`restProjectionForKind`).** Each tool kind is one of:

- **`stateless`**: pure request/response (`search_knowledge`, `get_chat_grounding`, browse/get, recent changes, e-services, feeds). Projects on any projected channel.
- **`session`**: file-workbench (`ingest_urls`, `qa`, `summarize`, `list_files`, `delete_file`, table tools). A stateful multi-call flow keyed on a session id. **Projects on `api_key` channels only**, with the session derived from OpenWebUI's per-chat `X-Session-Id` header, **namespaced by the api key** (`sha256(apiKeyId:X-Session-Id)`) so one caller's chat can't reach another's files. A session tool called with no `X-Session-Id` returns `400`. `none` channels omit session tools entirely.
- **`excluded`**: never projected. `ask_user` (needs elicitation), `management_op` (the privileged control plane), and, as a revisitable curation choice, `deep_retrieve` / `overview` (heavy multi-hop loops that emit `notifications/progress`).

The projection flattens any discovery or code exposure to the full tool list. OpenWebUI calls user-configured tool servers from the browser, so Ladan's CORS allow-lists `X-Session-Id` (and `Authorization`) and the host must be browser-reachable. Going OpenAPI moves the surface out from behind a host's admin gate — the grant's ceiling is the access-control boundary, not defense-in-depth.

Source: `src/app/mcp/runtime/[channelRef]/openapi.json/route.ts`, `src/app/mcp/runtime/[channelRef]/tools/[toolName]/route.ts`, `src/lib/mcp/rest-projection.ts`, `src/lib/mcp/tools/tool-metadata.ts` (`restProjectionForKind`).

## Shared machinery

Both families — the mounts on `/mcp/{slug}` and the channels on `/mcp/runtime/{channelRef}` — run through one transport shell, `src/lib/mcp/streamable-http-handler.ts`. It owns the session map, the idle sweep, the stateless reconstitute path, the elicitation gate, tracing, audit, and the `WWW-Authenticate` mapping. A route contributes only its `resolve` function.

Sessions are keyed by `apiKeyId + exposure + sessionId` across both families. A session minted on one surface and replayed against another returns 404, because the cached entry records the surface that owns it.

Audit rows from a runtime channel carry `target_type = "service_channel"` and `target_id = service_channel.id`.

## Upgrading past the endpoint generation

The configured-endpoint generation (`mcp_server` rows, templates, the `/mcp-servers` and `/api-keys` pages) is removed. Migration `0166` drops the table behind a guard: if any `mcp_server` row remains, the migration **refuses with an error** naming the fix — check out the previous release, adopt the deliveries via the service migration inbox (or delete the endpoints deliberately), then upgrade. On an adopted deployment nothing else changes: channel bearers are untouched, managed integrations were re-pointed to their runtime URLs by the adoption sync, and stale provisioning fingerprints clear on the next sync.

### Configuration does not come across

Adoption preserves a delivery's **access** — the grant, its collection ceiling, its capability set, its content-tag slice — and none of its **configuration**. The endpoints carried their models and retrieval settings as template parameters; the derived surface has no such thing, so those settings are re-declared per service after the upgrade as [service runtime policy](services.md#runtime-policy).

Run the preflight against the old database, on the previous release, before upgrading. It prints exactly what will be lost and exits non-zero when anything is:

```bash
docker exec ladan-dev bash -lc "cd /workspace && bun run scripts/preflight-endpoint-policy.ts"
```

| Old template parameter                                                                           | Disposition in this release                                                      |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `rerank_model_id`, `deep_retrieve_rerank_model_id`, `overview_rerank_model_id`                   | runtime policy `rerank` — **one per service**, not per tool                      |
| `judge_model_id`, `overview_model_id`, `research_model_id`, `file_completion_model_id`           | runtime policy `completion` — one per service                                    |
| `overview_groundedness_model_id`, `research_groundedness_model_id`, `file_groundedness_model_id` | runtime policy `groundedness` — one per service                                  |
| `transcription_model_id`                                                                         | runtime policy `transcription`                                                   |
| `authority_floor`, `no_mix`                                                                      | runtime policy `authorityFloor`, `noMix`                                         |
| `groundedness_sample_percent`                                                                    | runtime policy `groundednessSamplePercent`                                       |
| `result_ui`                                                                                      | runtime policy `resultUi`                                                        |
| `enable_*` toggles                                                                               | **derived** — the service's capability bundles and its corpus decide             |
| `embedding_model_id`, `file_embedding_model_id`                                                  | **derived** — the collection's own model, and the deployment default for uploads |
| `file_ttl_hours`, `max_files_per_session`, `skip_session_check`                                  | **retired**, no replacement                                                      |
| `names` (e.g. `ingest_audiofiles`)                                                               | **retired** — wire names are uniform                                             |
| `dcat`                                                                                           | `service.dcat`, re-declared with `set_service_dcat`                              |

An endpoint whose settings differed **per tool** — a cheaper judge for `deep_retrieve` than for `overview`, say — has no single-service equivalent, because v1 policy is service-level. Split those into separate services, one per configuration.

Source: src/lib/runtime/, src/lib/mcp/streamable-http-handler.ts, src/app/mcp/runtime/, src/lib/mcp/system-mounts.ts, docs/services.md, docs/access-model.md
