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

One MCP tool _kind_ (`management_op`) backs every operation. The template materializes one focused tool per entry in `src/lib/mcp/tools/management/registry.ts` (`list_collections`, `create_collection`, `delete_collection`, `rotate_api_key`, `create_embedding_model`, …). The registry computes tools at request time. There are no stored tool rows, so adding an operation is a single registry entry. Coverage tracks the operator UI: collections (incl. tags and the goal-first `suggest_space_setup` / `apply_space_setup` [space-setup assistant](./space-setup.md)), sources (crawl, push, dataset, bulk URL import), MCP servers (incl. template provisioning and parameter updates), API keys, providers/models (incl. standby probes), users, evaluations, compliance/PII, cost caps, recipes, instance settings (incl. the `set_query_tracking` opt-in behind [Insights](./insights.md) and the [morning brief](./morning-brief.md), and `set_source_type_enabled` for the per-source-type availability switches — push is off by default), and the OpenWebUI + Eneo integrations (connection CRUD, OpenWebUI connection setup, grant provisioning).

A handful of operator features are deliberately NOT projected as ops: raw binary file upload (use the URL-ingest tools instead), paged file listings (the non-paged `list_files` covers agents), and the UI's generic bulk executor (agents loop the single-item ops).

A few ops surface reference data rather than wrap a command, each mirroring a picker the operator UI already offers so an agent uses canonical values instead of guessing:

- `search_municipalities` returns a Swedish municipality's canonical Open ePlatform e-service portal URL (the same registry the "Add source" form autocompletes from). Use the result as the source `url` + `crawlType: "open_eplatform"`.
- `list_feed_templates` returns the curated RSS/Atom feed slice of the source catalog (Riksdagen document feeds, SKR, …). Use a row's `feedUrl` as the source `url` + `crawlType: "feed"` — or prefer `install_catalog_source`, which installs a full catalog entry (feed, crawl preset, dataset, or e-service portal) the way the /open-data page does, including the auto-minted per-provider knowledge space.
- `list_mcp_templates` returns the built-in MCP server templates the `/mcp-servers` UI provisions from, each with its declared parameters (key, type, required).

The surface is large (~180 tools), so the management server runs with **progressive tool discovery** (the standard `search_tools` / `load_tools` flow, here forced by the template). `tools/list` starts with the two meta-tools plus two pinned orientation tools (`list_collections`, `list_mcp_servers`). The model calls `search_tools` to find what it needs — the top matches are activated automatically; `load_tools` activates by exact name. A no-match search returns a per-resource digest of the whole op catalog instead of a dead end. Source: `src/lib/mcp/discovery.ts` (the management template declares `discoveryConfig.enabled`).

## Authorization

A management tool builds an `AuthzContext` from the caller and **denies when there is none**, so a server misconfigured as `auth_mode: none` fails safe.

- **Operator playground** (in-memory): the chat / per-tool-test routes are admin-gated (`requireCanApi("manage", "McpServer")`) and thread the operator's id + RBAC role onto `ctx.actor`. Tools authorize against that role.
- **Over the wire** (`/mcp/{slug}`): the server uses `auth_mode: api_key`. Admin access is a grant carrying the **`management` capability**, an explicit-only capability that a `null` (unscoped) capability scope never confers. The grant's capability array must literally list `management`, and minting such a grant is itself an admin-only action, so the grant _is_ the admin grant. Treat it like a root credential. Attenuation applies: a scoped api-key mints a child with `management` only when its own capabilities contain it.
- **OAuth** is carried as the caller's `sub` but rejected by the management authz path in this version.

Every mutation is audited twice over the wire: the route's `mcp.tool.call` envelope plus the command's domain entry (`admin.collection.create`, etc.). Both are intended.

## Results and titles

Every op returns two channels: a **human-readable text block** and the raw result in **`structuredContent`** (wrapped as `{ result: … }`). The text block is rendered markdown, not a JSON dump — record lists become tables with informative columns first (name, slug, status, …) and id columns last, ISO timestamps humanize to minute precision, and long lists truncate with a pointer to the structured result. Chat hosts show this directly; programmatic consumers (and code mode, which unwraps the `{ result }` envelope) read `structuredContent`. An op can override the generic rendering with a `present` function in its registry entry.

Tool **titles** localize to the deployment locale (`MCP_DEFAULT_LOCALE`), like every other tool surface: a Swedish deployment shows "Lista datasetkällor" on the tool-call card instead of "List dataset sources". Descriptions stay English (the LLM-facing selection signal). The catalog lives in `src/lib/mcp/i18n/management-titles.ts`, keyed by op name; a completeness test fails when a new registry op lacks a Swedish title.

Source: `src/lib/mcp/render-text.ts`, `src/lib/mcp/tools/management/build.ts`, `src/lib/mcp/i18n/management-titles.ts`.

## Destructive actions and elicitation

Destructive or irreversible operations (`delete_*`, `revoke_api_key`, `rotate_api_key`, `rollback_model_migration`, `cleanup_model_migration`, `discard_model_migration`, …) are gated by a confirmation:

1. If the call already carries `confirm: true`, it proceeds.
2. Otherwise, if the client declared the MCP `elicitation` capability and the session supports a round trip, the tool sends an `elicitation/create` with a Yes / Cancel choice (the operator playground renders it as buttons). It proceeds only on an explicit confirm.
3. Otherwise (non-interactive wire client), the tool returns a message asking the caller to re-invoke with `confirm: true`.

**Strict mode** (`ToolContext.confirmMutations`, set automatically for the assistant chat against any management-template server): EVERY mutating op — not just destructive ones — requires the elicitation confirm, the `confirm` bypass field is removed from the tool schemas entirely, and a model-supplied `confirm: true` is ignored whenever elicitation is available. The operator's click is the only way a change executes. Ops without a hand-written summary confirm with their title plus the exact argument object, so the operator approves the concrete change. Wire clients are unaffected — automation keeps the `confirm: true` flow above.

Source: `src/lib/mcp/tools/management/confirm.ts`, `build.ts`.

## Global assistant chat

Admins get a floating **assistant chat** on every operator page (the pill in the bottom-right corner, or `Cmd/Ctrl+J`). It is the management surface as a conversation: the chat drives the management server's tools over the in-memory transport with the operator's own session and RBAC role, so "create a knowledge space for the school office and crawl example.se into it" works from any page. Every mutation lands in the audit log under the operator's identity.

The admin chat runs in **strict mode**: every state-changing tool call pops a Yes / Cancel confirmation the operator must approve (see strict mode above — the model cannot bypass it), and the system prompt instructs the model to ask a clarifying question and stop when an instruction is ambiguous, resolve names to exact ids by reading state first, and make one change at a time. The plan-then-act flow still applies on top: mutating intents get a read-only planning pass before the confirmed act pass.

On an Access grant's detail page the chat gains a second mode: **impersonation**. Switching to it runs the conversation under that grant's effective scope against the endpoint selected on the page — the old grant playground, sharing the page's session so files ingested in the chat appear in the page's file panels. Leaving the page ends impersonation and returns the chat to admin mode; the admin conversation survives navigation.

The widget has two sizes, a corner panel and a full-height side panel, both non-modal so the page stays usable while chatting. Open state and size persist across reloads. Editors and viewers never see the chat (management and grants are admin-only resources).

Source: `src/app/[locale]/(app)/_components/global-chat/`, `src/app/api/mcp-playground/chat/route.ts`.

## Setup

1. Create a server from the **Management** template (operator UI → MCP servers → new from template), choosing `auth_mode: api_key`.
2. Mint a grant at `/api-keys` whose capability scope includes `management`. Store the token securely, since it has admin authority. In a dev checkout, `bun run mcp:sync` mints this grant for the management entry in `.mcp.json` automatically.
3. Point an MCP client at `/mcp/<slug>` with `Authorization: Bearer <token>`, or use the global assistant chat (no token needed, it uses your operator session).

A grant carrying `management` lists the management endpoint on its Access detail page like any data endpoint: the Connect tab shows the `/mcp/management` URL, the Effective tools tab lists the management ops the grant reaches, and the assistant chat's impersonation mode can target the endpoint under the grant's scope. Grants without the capability never see the endpoint there — for them it stays a hidden system surface, as does the grounding mount for everyone. The management surface is a code-registered system mount (`src/lib/mcp/system-mounts.ts`) — no `mcp_server` row exists behind `/mcp/management`. Source: `src/lib/mcp/grant-connections.ts`, `src/lib/mcp/system-mounts.ts`.

## Notes

- Tool descriptions and `.describe()` text are English only (MCP surfaces are out of scope for the operator UI's i18n).
- The per-tool "Test" dialog and the chat surfaces (global assistant, playgrounds) all thread the operator's id + role onto the actor, so management ops authorize against the operator's RBAC role in every in-app surface.
