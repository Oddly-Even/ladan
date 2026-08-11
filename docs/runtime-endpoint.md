# Runtime endpoints

A published service channel serves its own MCP endpoint at `/mcp/runtime/{channelRef}`. The tool surface behind that URL is **derived at request time**, not configured. There is no `mcp_server` row for it, no template, and no per-endpoint tool toggles.

This is the endpoint an integration installs. Configured endpoints (`/mcp/{slug}`) remain for the management control plane and for hand-made anonymous surfaces.

## Derivation chain

One request resolves through four steps:

```
channelRef  ->  service_channel  ->  api_key (grant)  ->  service policy  ->  tools
```

1. **`channelRef` to channel.** `service_channel.channel_ref` is an opaque, URL-safe token. It is not the row's uuid, so the URL leaks no internal identifier and a channel can be re-pointed without exposing key material.
2. **Channel to grant.** `service_channel.api_key_id` carries a global unique index, so a grant belongs to at most one channel and the channel to grant lookup is total.
3. **Grant to ceiling.** The grant owns the collection ceiling, the capability set, and any ABAC bindings. Authorization lives entirely on the grant. The endpoint itself performs no access check of its own.
4. **Ceiling to tools.** `runtimeToolResolver` materializes the full read cluster over the ceiling's collections through `buildToolDefinitions`, the same pipeline the templates use. Capability filtering and read-only filtering happen downstream in `createMcpServerInstance`, unchanged.

The consequence operators care about: a service with five knowledge spaces exposes **one** URL and **one** tool surface, regardless of how many embedding models those spaces span.

## The bearer must be the channel's own grant

On an `api_key` channel, the presented bearer has to resolve to `service_channel.api_key_id`. Any other valid grant is rejected with the same `invalid_token` response a garbage token gets, so the endpoint is not an oracle for which grants exist.

This tightens the older posture, where any grant with the `mcp` surface authenticated against any `api_key` endpoint and saw its own ceiling. A runtime URL is bound to one credential.

## Surface identity

`ToolContext.mcpServerId` is set to `service_channel.id`. That id is the surface identity everywhere downstream:

- `usage_event.mcp_server_id` (a soft reference, no foreign key) attributes serving cost to the channel.
- File-workbench storage keys are `mcp/{channelId}/{sessionId}/...` and `uploaded_file.mcp_server_id` holds the channel id, so uploads and ingest work on this surface.
- Discovery mode namespaces its per-session loaded-tool set in Redis under the same id.

The public completion chat keeps its all-zeros sentinel id, because that surface is read-only and stores nothing.

## Configuration is deployment-wide

The models the gated tools run on are deployment defaults: the registered default completion model and the registered default transcription model. There is no per-service or per-channel model pinning, and no `runtime_profile` table.

Either model may be absent. The surface degrades by omitting the tools that need it:

| Missing model               | Tools omitted                                                                          |
| --------------------------- | -------------------------------------------------------------------------------------- |
| Completion                  | `deep_retrieve`, `overview`, `research`, and `qa` / `summarize` over uploaded files    |
| Transcription               | `ingest_audiofiles` and the transcript read tools                                      |
| Embedding (default)         | the whole ephemeral file workbench                                                     |
| Helper completion (default) | nothing omitted — `overview` / `research` / file `qa` run without groundedness scoring |

Groundedness scoring on the runtime surface rides on the deployment's **helper-default** completion model (the template generation's per-endpoint groundedness pins and sampling percent have no runtime counterpart): registered ⇒ the synthesis tools score every report; absent ⇒ they run unscored.

`RuntimeToolModels` in `src/lib/runtime/policy.ts` is the seam a per-service runtime profile plugs into later. Resolve it from the service row instead of the deployment and nothing downstream changes.

Corpus-free kinds do not depend on the collection set, so a collection-less service (dataportal, file workbench, audio) still serves its declared activity. `ask_user` and `get_chat_grounding` are emitted on every channel (capability-exempt; grounding reads the instance settings, since a channel has no template parameters). The dataportal trio (`search_dataportal`, `get_dataportal_dataset`, `find_dataportal_organisations`) is emitted for every surface and dropped downstream from channels whose service does not declare the `dataportal` capability. Parity with the template surface is pinned by `tests/integration/runtime-surface-parity.test.ts` and `tests/integration/runtime-surface-equivalence.test.ts`.

## Auth modes

A channel carries a `credential_mode`, set at publish time from the destination choice:

- **`api_key`**: the integration installs the channel's bearer. This mode also serves the REST/OpenAPI projection at `/mcp/runtime/{channelRef}/openapi.json` and `/mcp/runtime/{channelRef}/tools/{name}`, for OpenAPI tool-server hosts such as OpenWebUI.
- **`enterprise_oauth`**: the destination brokers per-user tokens against Ladan's embedded authorization server. The channel URL is the OAuth audience. The channel's grant supplies the ceiling and the ABAC bindings, narrowed per verified identity. `mcp_server.grant_id` plays no role for channels. A nullable `service_channel.required_scopes` carries the same tri-state as endpoints had: NULL inherits `OAUTH_DEFAULT_SCOPES`, an explicit empty array skips the scope check.
- **`none`**: an anonymous public channel (the `public_mcp` publish destination). No credential is required, and a presented bearer is ignored rather than validated, so the endpoint never acts as a token oracle. The channel's grant exists purely as the enforcement row supplying the ceiling: its bearer is never revealed, rotation is refused, and revoking it is the kill switch. Publishing is gated on every attached knowledge space's high-water sensitivity being `public` and on the service declaring no session-intake capability (`file_workbench`, `audio`, `ingest`). Serves the REST/OpenAPI projection, stateless-only.

`enterprise_oauth` channels return 404 on the REST projection paths, mirroring the configured-endpoint gate: an OAuth surface must not be probeable with a static bearer.

## Exceptions

Two surfaces stay on `/mcp/{slug}`:

- **`/mcp/management`**: the privileged control plane. It is deployment infrastructure, not a service outcome, and it is reached on the capability axis rather than a collection ceiling.
- **`none`-auth endpoints**: fully open, anonymous surfaces. They need no grant, so there is nothing for a channel to derive from. Treat these as a specialist exception, created by hand.

`runtime` is a reserved endpoint slug. The slug minting path refuses it so a configured endpoint can never shadow the runtime route. Next's App Router resolves the static `runtime` segment before the `[slug]` segment, and a route test pins both behaviors.

## Reserved and shared machinery

Both endpoint families run through one transport shell, `src/lib/mcp/streamable-http-handler.ts`. It owns the session map, the idle sweep, the stateless reconstitute path, the elicitation gate, tracing, audit, and the `WWW-Authenticate` mapping. A route contributes only its `resolve` function.

Sessions are keyed by `apiKeyId + exposure + sessionId` across both families. A session minted on one surface and replayed against another returns 404, because the cached entry records the surface that owns it.

Audit rows from a runtime channel carry `target_type = "service_channel"` and `target_id = service_channel.id`. `audit_log.target_type` is a free string, so this needs no schema change.

## Moving an existing deployment

Ladan is pre-production, so there is no data migration for provisioning bindings. What an existing deployment has to do once:

1. **Managed channels** (published to OpenWebUI or Eneo): re-run the channel's sync from its service page. The provisioner registers the new runtime URL and removes nothing else. Until you do, the integration keeps calling the old configured endpoint, which still answers.
2. **Direct-MCP channels**: the credential reveal now shows the runtime URL. Re-point the client at it. The bearer is unchanged, so nothing has to be rotated.
3. **Stored provisioning fingerprints** all read stale after the upgrade. That is the correct signal: the installed URL really did change. A sync clears it.

Configured endpoints keep working throughout. Nothing is deleted by upgrading.

Source: src/lib/runtime/, src/lib/mcp/streamable-http-handler.ts, src/app/mcp/runtime/, docs/services.md, docs/access-model.md
