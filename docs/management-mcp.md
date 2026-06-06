# Management MCP server

The **management** template exposes the operator control plane over MCP: an agent can inspect the deployment (collections, sources, MCP servers, API keys, provider credentials and models, completion endpoints), run runtime operations (crawl runs, key rotation, file ingest, model migrations, users, evaluations, OpenWebUI pairing), and change configuration through the versioned config-document flow — as focused MCP tools. It is the same surface as the web UI, driven by the same code.

**Configuration is changed only through the config document, not per-resource CRUD.** There are no `create_collection` / `update_mcp_server` / `create_embedding_model` / `create_source` (etc.) tools. To add, edit, or remove a configured resource you edit the declarative `LadanConfigSpec` and promote it: `export_config` (or `create_draft { forkFromActive: true }`) → edit the spec → `update_draft` → `validate_config` → `promote_config`. The one-shot `plan_config` / `apply_config` pair does the same against an inline spec without a stored draft. The surviving per-resource tools are reads (`list_*` / `get_*`) and imperative/runtime operations only.

Source: `src/mcp-templates/management.ts`, `src/lib/mcp/tools/management/**`, `src/lib/commands/**`.

## One model, two views

The web UI's server actions (`src/app/actions/**`) and the management tools are two **view layers** over one **command layer** (`src/lib/commands/**`). Each command owns the RBAC check, validation, audit, and the service call; it takes already-validated input and an `AuthzContext` (who is acting + their ability) instead of reaching for the ambient session:

```
web action  ─┐                         ┌─ requireCan via authzFromSession (operator cookie)
             ├─▶  xCommand(authz, input)  ┤
MCP tool   ─┘                         └─ authzFromActor (api-key = admin, or operator)
                  └ Schema.parse · withAudit · service fn (src/lib/**)
```

Because both views call the identical command, behaviour, validation (the same `src/lib/schemas/**` Zod schema feeds the action, the command, and the tool's `inputSchema`), and audit (the same `admin.<resource>.<op>` entry) can't drift. Source: `src/lib/auth/authz-context.ts`.

## Tool surface and discovery

One MCP tool _kind_ (`management_op`) backs every operation; the template materializes one focused tool per entry in `src/lib/mcp/tools/management/registry.ts` (`list_collections`, `rotate_api_key`, `trigger_run`, `start_model_migration`, the config-document tools, …). Tools are computed from the registry at request time — there are no stored tool rows, so adding an operation is a single registry entry. The registry holds read tools, runtime/imperative tools, and the config-document tools — no per-resource config CRUD.

A few ops surface reference data rather than wrap a command, each mirroring a picker the operator UI already offers so an agent uses canonical values instead of guessing:

- `search_municipalities` returns a Swedish municipality's canonical Open ePlatform e-service portal URL (the same registry the "Add source" form autocompletes from) — use the result as the source `url` + `crawlType: "open_eplatform"`.
- `list_feed_templates` returns the curated RSS/Atom feed catalog (Riksdagen document feeds, SKR, …) the "Add source" feed picker offers — use a row's `feedUrl` as the source `url` + `crawlType: "feed"`.
- `list_mcp_templates` returns the built-in MCP server templates the `/mcp-servers` UI provisions from, each with its declared parameters (key, type, required).

**Configuration changes go through the config document.** All configured state is described by one declarative `LadanConfigSpec` (Terraform-style desired state over the whole deployment), edited and promoted through versioned drafts:

- `export_config` — dump live state as a spec (secrets as placeholder refs), read-only.
- `plan_config` / `apply_config` — preview the delta for an inline spec (read-only), then converge to it (destructive — prune is gated by the elicitation confirm). One-shot, no stored draft.
- `create_draft` / `update_draft` / `validate_config` / `promote_config` — the versioned-document flow: fork a draft from the active version, replace its spec, validate it against live state, then promote it to active (which applies it and supersedes the prior version).
- `list_config_versions` / `get_config_version` / `diff_config_versions` / `discard_draft` / `config_drift` — inspect history, compare versions, drop a draft, and check whether live state still matches the active document.

Creating, editing, or removing any configured resource (collection, MCP server, provider credential, model, crawl source, completion endpoint, API-key scope) is done by editing the spec and promoting it — there are no imperative `create_*`/`update_*`/`delete_*` config tools. See [Declarative configuration](declarative-config.md).

The surface is large (~80 tools), so the management server runs with **progressive tool discovery** (the same `search_tools` / `load_tools` flow as gateway servers). `tools/list` starts with the two meta-tools plus two pinned orientation tools (`list_collections`, `list_mcp_servers`); the model calls `search_tools` to find what it needs, then `load_tools` to activate them. Source: `src/lib/mcp/discovery.ts` (the management template declares `discoveryConfig.enabled`).

## Authorization

A management tool builds an `AuthzContext` from the caller and **denies when there is none**, so a server misconfigured as `auth_mode: none` fails safe.

- **Operator playground** (in-memory): the chat / per-tool-test routes are admin-gated (`requireCanApi("manage", "McpServer")`) and thread the operator's id + RBAC role onto `ctx.actor`. Tools authorize against that role.
- **Over the wire** (`/mcp/{slug}`): the server uses `auth_mode: api_key`. An API key granted access to the management server carries **admin authority** over the management commands — granting that access is itself an admin-only action, so the grant _is_ the admin grant. Treat such a key like a root credential.
- **OAuth** is carried as the caller's `sub` but rejected by the management authz path in this version.

Every mutation is audited twice over the wire: the route's `mcp.tool.call` envelope plus the command's domain entry (`admin.collection.create`, etc.) — both intended.

## Destructive actions and elicitation

Destructive or irreversible operations (`delete_file` / `bulk_delete_files`, `delete_user`, `delete_eval_set`, `revoke_api_key`, `rotate_api_key`, `rollback_model_migration`, `cleanup_model_migration`, `discard_model_migration`, `apply_config` / `promote_config` with prune, `discard_draft`, …) are gated by a confirmation:

1. If the call already carries `confirm: true`, it proceeds.
2. Otherwise, if the client declared the MCP `elicitation` capability and the session can carry a round trip, the tool sends an `elicitation/create` with a Yes / Cancel choice (the operator playground renders it as buttons). It proceeds only on an explicit confirm.
3. Otherwise (non-interactive wire client), the tool returns a message asking the caller to re-invoke with `confirm: true`.

Source: `src/lib/mcp/tools/management/confirm.ts`, `build.ts`.

## Setup

1. Create a server from the **Management** template (operator UI → MCP servers → new from template), choosing `auth_mode: api_key`.
2. Mint an API key at `/api-keys` scoped to that server. Store the token securely — it has admin authority.
3. Point an MCP client at `/mcp/<slug>` with `Authorization: Bearer <token>`, or open the in-app playground chat against the server (no token needed; uses your operator session).

## Notes

- Tool descriptions and `.describe()` text are English only (MCP surfaces are out of scope for the operator UI's i18n).
- The per-tool "Test" dialog dispatches via `runTool`, which doesn't implement `management_op` — test management tools through the playground chat instead.
