# Management MCP server

The **management mount** exposes the operator control plane over MCP. An agent does anything the admin UI does (manage collections, sources, services and their channels, grants, provider credentials and models, users, evaluations, and uploaded files) as focused MCP tools. It is the same surface as the web UI, driven by the same code.

The mount is **code-registered** (`src/lib/mcp/system-mounts.ts`): `/mcp/management` has no database row, no template, and no per-deployment configuration, so a deployment can never lose or misconfigure its control plane. Together with `/mcp/grounding` it is the whole `/mcp/{slug}` family. Every product surface is a service channel's runtime endpoint (see [Runtime endpoints](./runtime-endpoint.md)).

Source: `src/lib/mcp/system-mounts.ts`, `src/lib/mcp/tools/management/**`, `src/lib/commands/**`.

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

One MCP tool _kind_ (`management_op`) backs every operation. The mount materializes one focused tool per entry in `src/lib/mcp/tools/management/registry.ts` (`list_collections`, `create_collection`, `publish_service_channel`, `rotate_api_key`, `create_embedding_model`, …). The registry computes tools at request time. There are no stored tool rows, so adding an operation is a single registry entry. Coverage tracks the operator UI: collections (incl. tags and the goal-first `suggest_space_setup` / `apply_space_setup` [space-setup assistant](./space-setup.md)), sources (crawl, push, dataset, bulk URL import), **services and their channels** (create/update/publish/rotate/unpublish, the expert shortcut `create_direct_service`, the read-only `diagnose_service_channel`, REST intake via `set_service_channel_rest_intake`, DCAT via `set_service_dcat` / `set_management_dcat`, and the migration inbox: `list_service_migration_inbox`, `list_service_candidates`, `adopt_service_candidate`, `migrate_eligible_services`, `confirm_service_migration`), API keys, providers/models (incl. standby probes), users, evaluations, compliance/PII, cost caps, recipes, instance settings (incl. the `set_query_tracking` opt-in behind [Insights](./insights.md) and the [morning brief](./morning-brief.md), and `set_source_type_enabled` for the per-source-type availability switches — push is off by default), and the OpenWebUI + Eneo integrations (connection CRUD, OpenWebUI connection setup, grant provisioning, and the read-only `get_eneo_personal_chat_status` for the [personal-chat](./eneo.md#publish-a-service-to-eneos-personal-chat) precondition).

A handful of operator features are deliberately NOT projected as ops: raw binary file upload (use the URL-ingest tools instead), paged file listings (the non-paged `list_files` covers agents), and the UI's generic bulk executor (agents loop the single-item ops).

A few ops surface reference data rather than wrap a command, each mirroring a picker the operator UI already offers so an agent uses canonical values instead of guessing:

- `search_municipalities` returns a Swedish municipality's canonical Open ePlatform e-service portal URL (the same registry the "Add source" form autocompletes from). Use the result as the source `url` + `crawlType: "open_eplatform"`.
- `list_feed_templates` returns the curated RSS/Atom feed slice of the source catalog (Riksdagen document feeds, SKR, …). Use a row's `feedUrl` as the source `url` + `crawlType: "feed"` — or prefer `install_catalog_source`, which installs a full catalog entry (feed, crawl preset, dataset, or e-service portal) the way the /open-data page does, including the auto-minted per-provider knowledge space.

The surface is large (228 ops), so the mount defaults to **progressive tool discovery** (the standard `search_tools` / `load_tools` flow, declared by the mount's `exposureFor`). `tools/list` starts with the two meta-tools plus two pinned orientation tools (`list_collections`, `list_services`). The model calls `search_tools` to find what it needs — the top matches are activated automatically; `load_tools` activates by exact name. A no-match search returns a per-resource digest of the whole op catalog instead of a dead end. A client overrides the default with `?tools=` on the URL. Source: `src/lib/mcp/discovery.ts`, `src/lib/mcp/system-mounts.ts`.

## Authorization

A management tool builds an `AuthzContext` from the caller and **denies when there is none**, so the mount fails safe with no authenticated actor.

- **Operator surfaces** (in-memory): the assistant-chat / per-tool-test routes are admin-gated (`requireCanApi("manage", "McpServer")`) and thread the operator's id + RBAC role onto `ctx.actor`. Tools authorize against that role.
- **Over the wire** (`/mcp/management`): the mount authenticates like any `api_key` surface — any mcp-surface grant presents its bearer, but the tools it then sees are its own capability ceiling. Admin access requires a grant carrying the **`management` capability**, an explicit-only capability that a `null` (unscoped) capability scope never confers. The grant's capability array must literally list `management`, and minting such a grant is itself an admin-only action, so the grant _is_ the admin grant. Treat it like a root credential. Attenuation applies: a scoped api-key mints a child with `management` only when its own capabilities contain it.

Every mutation is audited twice over the wire: the route's `mcp.tool.call` envelope plus the command's domain entry (`admin.collection.create`, etc.). Both are intended.

## Results and titles

Every op returns two channels: a **human-readable text block** and the raw result in **`structuredContent`** (wrapped as `{ result: … }`). The text block is rendered markdown, not a JSON dump — record lists become tables with informative columns first (name, slug, status, …) and id columns last, ISO timestamps humanize to minute precision, and long lists truncate with a pointer to the structured result. Chat hosts show this directly; programmatic consumers (and code mode, which unwraps the `{ result }` envelope) read `structuredContent`. An op can override the generic rendering with a `present` function in its registry entry.

Tool **titles** localize to the deployment locale (`MCP_DEFAULT_LOCALE`), like every other tool surface: a Swedish deployment shows "Lista datasetkällor" on the tool-call card instead of "List dataset sources". Descriptions stay English (the LLM-facing selection signal). The catalog lives in `src/lib/mcp/i18n/management-titles.ts`, keyed by op name; a completeness test fails when a new registry op lacks a Swedish title.

Source: `src/lib/mcp/render-text.ts`, `src/lib/mcp/tools/management/build.ts`, `src/lib/mcp/i18n/management-titles.ts`.

## Destructive actions and elicitation

Destructive or irreversible operations (`delete_*`, `revoke_api_key`, `rotate_api_key`, `rollback_model_migration`, `cleanup_model_migration`, `discard_model_migration`, …) are gated by a confirmation:

1. If the call already carries `confirm: true`, it proceeds.
2. Otherwise, if the client declared the MCP `elicitation` capability and the session supports a round trip, the tool sends an `elicitation/create` with a Yes / Cancel choice (the in-app chat renders it as buttons). It proceeds only on an explicit confirm.
3. Otherwise (non-interactive wire client), the tool returns a message asking the caller to re-invoke with `confirm: true`.

**Strict mode** (`ToolContext.confirmMutations`, set automatically for the assistant chat against the management mount): EVERY mutating op — not just destructive ones — requires the elicitation confirm, the `confirm` bypass field is removed from the tool schemas entirely, and a model-supplied `confirm: true` is ignored whenever elicitation is available. The operator's click is the only way a change executes. Ops without a hand-written summary confirm with their title plus the exact argument object, so the operator approves the concrete change. Wire clients are unaffected — automation keeps the `confirm: true` flow above.

Source: `src/lib/mcp/tools/management/confirm.ts`, `build.ts`.

## Global assistant chat

Admins get a floating **assistant chat** on every operator page (the pill in the bottom-right corner, or `Cmd/Ctrl+J`). It is the management surface as a conversation: the chat drives the mount's tools over the in-memory transport with the operator's own session and RBAC role, so "create a knowledge space for the school office and crawl example.se into it" works from any page. Every mutation lands in the audit log under the operator's identity.

The admin chat runs in **strict mode**: every state-changing tool call pops a Yes / Cancel confirmation the operator must approve (see strict mode above — the model cannot bypass it), and the system prompt instructs the model to ask a clarifying question and stop when an instruction is ambiguous, resolve names to exact ids by reading state first, and make one change at a time. The plan-then-act flow still applies on top: mutating intents get a read-only planning pass before the confirmed act pass.

The chat targets the system mounts only. Grant-scoped inspection moved to the service page: the `diagnose_service_channel` op (and the service page's diagnosis panel) resolves a channel's effective access exactly as the wire does, lists each declared knowledge space with a reachability reason, and optionally simulates an end-user's role/group claims through the ABAC narrowing.

The widget has two sizes, a corner panel and a full-height side panel, both non-modal so the page stays usable while chatting. Open state and size persist across reloads. Editors and viewers never see the chat (management is an admin-only resource).

Source: `src/app/[locale]/(app)/_components/global-chat/`, `src/app/api/mcp-playground/chat/route.ts`.

## Setup

There is nothing to create — the mount is always mounted. To operate over the wire:

1. Mint a grant whose capability scope includes `management`. Use the global assistant chat or the per-tool Test dialog (both run under your operator session, no grant needed), or an existing management grant over the wire (`create_api_key` with `capabilities: ["management"]` — attenuation applies). Store the token securely, since it has admin authority. In a dev checkout, `bun run mcp:sync` (`scripts/sync-mcp-json.ts`) mints this grant for the management entry in `.mcp.json` automatically.
2. Point an MCP client at `/mcp/management` with `Authorization: Bearer <token>`.

Grants without the `management` capability authenticate on the mount but see zero tools — for them it stays a hidden system surface, as does the grounding mount for everyone.

## Notes

- Tool descriptions and `.describe()` text are English only (MCP surfaces are out of scope for the operator UI's i18n).
- The per-tool "Test" dialog and the assistant chat both thread the operator's id + role onto the actor, so management ops authorize against the operator's RBAC role in every in-app surface.
