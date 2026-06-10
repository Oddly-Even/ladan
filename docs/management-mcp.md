# Management MCP server

The **management** template exposes the operator control plane over MCP. An agent does anything the admin UI does (manage collections, sources, MCP servers, API keys, provider credentials and models, users, evaluations, and uploaded files) as focused MCP tools. It is the same surface as the web UI, driven by the same code.

Source: `src/mcp-templates/management.ts`, `src/lib/mcp/tools/management/**`, `src/lib/commands/**`.

## One model, two views

The web UI's server actions (`src/app/actions/**`) and the management tools are two **view layers** over one **command layer** (`src/lib/commands/**`). Each command owns the RBAC check, validation, audit, and the service call. It takes already-validated input and an `AuthzContext` (who is acting + their ability) instead of reaching for the ambient session:

```
web action  ─┐                         ┌─ requireCan via authzFromSession (operator cookie)
             ├─▶  xCommand(authz, input)  ┤
MCP tool   ─┘                         └─ authzFromActor (api-key = admin, or operator)
                  └ Schema.parse · withAudit · service fn (src/lib/**)
```

Because both views call the identical command, behaviour, validation (the same `src/lib/schemas/**` Zod schema feeds the action, the command, and the tool's `inputSchema`), and audit (the same `admin.<resource>.<op>` entry) never drift. Source: `src/lib/auth/authz-context.ts`.

## Tool surface and discovery

One MCP tool _kind_ (`management_op`) backs every operation. The template materializes one focused tool per entry in `src/lib/mcp/tools/management/registry.ts` (`list_collections`, `create_collection`, `delete_collection`, `rotate_api_key`, `create_embedding_model`, …). The registry computes tools at request time. There are no stored tool rows, so adding an operation is a single registry entry.

A few ops surface reference data rather than wrap a command, each mirroring a picker the operator UI already offers so an agent uses canonical values instead of guessing:

- `search_municipalities` returns a Swedish municipality's canonical Open ePlatform e-service portal URL (the same registry the "Add source" form autocompletes from). Use the result as the source `url` + `crawlType: "open_eplatform"`.
- `list_feed_templates` returns the curated RSS/Atom feed catalog (Riksdagen document feeds, SKR, …) the "Add source" feed picker offers. Use a row's `feedUrl` as the source `url` + `crawlType: "feed"`.
- `list_mcp_templates` returns the built-in MCP server templates the `/mcp-servers` UI provisions from, each with its declared parameters (key, type, required).

Three ops drive the declarative config engine (Terraform-style desired state over the whole deployment): `plan_config` (preview the delta for a `LadanConfigSpec`, read-only), `apply_config` (converge to the spec, destructive, with prune gated by the elicitation confirm), and `export_config` (dump live state as a spec, secrets as placeholder refs). See [Declarative configuration](declarative-config.md).

**Prefer the declarative flow for structural or multi-resource changes.** The per-resource `create_*`/`update_*` tools are best for a single targeted edit. For anything structural (changing a server's auth mode, connecting a server to collections, or editing several resources together), the flow `export_config`, edit the spec, `apply_config` is far less error-prone than chaining imperative calls. Some of those changes, e.g. connecting collections, aren't expressible imperatively at all.

The surface is large (~80 tools), so the management server runs with **progressive tool discovery** (the standard `search_tools` / `load_tools` flow, here forced by the template). `tools/list` starts with the two meta-tools plus two pinned orientation tools (`list_collections`, `list_mcp_servers`). The model calls `search_tools` to find what it needs, then `load_tools` to activate them. Source: `src/lib/mcp/discovery.ts` (the management template declares `discoveryConfig.enabled`).

## Authorization

A management tool builds an `AuthzContext` from the caller and **denies when there is none**, so a server misconfigured as `auth_mode: none` fails safe.

- **Operator playground** (in-memory): the chat / per-tool-test routes are admin-gated (`requireCanApi("manage", "McpServer")`) and thread the operator's id + RBAC role onto `ctx.actor`. Tools authorize against that role.
- **Over the wire** (`/mcp/{slug}`): the server uses `auth_mode: api_key`. Admin access is a grant carrying the **`management` capability**, an explicit-only capability that a `null` (unscoped) capability scope never confers. The grant's capability array must literally list `management`, and minting such a grant is itself an admin-only action, so the grant _is_ the admin grant. Treat it like a root credential. Attenuation applies: a scoped api-key mints a child with `management` only when its own capabilities contain it.
- **OAuth** is carried as the caller's `sub` but rejected by the management authz path in this version.

Every mutation is audited twice over the wire: the route's `mcp.tool.call` envelope plus the command's domain entry (`admin.collection.create`, etc.). Both are intended.

## Destructive actions and elicitation

Destructive or irreversible operations (`delete_*`, `revoke_api_key`, `rotate_api_key`, `rollback_model_migration`, `cleanup_model_migration`, `discard_model_migration`, …) are gated by a confirmation:

1. If the call already carries `confirm: true`, it proceeds.
2. Otherwise, if the client declared the MCP `elicitation` capability and the session supports a round trip, the tool sends an `elicitation/create` with a Yes / Cancel choice (the operator playground renders it as buttons). It proceeds only on an explicit confirm.
3. Otherwise (non-interactive wire client), the tool returns a message asking the caller to re-invoke with `confirm: true`.

Source: `src/lib/mcp/tools/management/confirm.ts`, `build.ts`.

## Setup

1. Create a server from the **Management** template (operator UI → MCP servers → new from template), choosing `auth_mode: api_key`.
2. Mint a grant at `/api-keys` whose capability scope includes `management`. Store the token securely, since it has admin authority. In a dev checkout, `bun run mcp:sync` mints this grant for the management entry in `.mcp.json` automatically.
3. Point an MCP client at `/mcp/<slug>` with `Authorization: Bearer <token>`, or open the in-app playground chat against the server (no token needed, it uses your operator session).

## Notes

- Tool descriptions and `.describe()` text are English only (MCP surfaces are out of scope for the operator UI's i18n).
- The per-tool "Test" dialog dispatches via `runTool`, which doesn't implement `management_op`. Test management tools through the playground chat instead.
