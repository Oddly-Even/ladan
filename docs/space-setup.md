# Space-setup assistant (build a kunskapsyta from a goal)

A goal-first way to set up a knowledge space and get it working in the chat tool
the team already uses. The operator describes a purpose in plain language, for
example "an assistant that answers Sundsvall residents' questions about building
permits", and Ladan returns existing knowledge spaces that already match plus a
proposed new one with a recommended source set. The operator reviews the
proposal, applies it in one step, makes the space reachable in their configured
integration, and tries a question against it without leaving the wizard.

This is orchestration over existing primitives. It creates nothing new in the
data model. It composes the collection-create flow, the
[source catalog](./source-catalog.md) install command, and the
[OpenWebUI](./openwebui.md) / [Eneo](./eneo.md) pairing.

## What a proposal contains

A suggestion answers the operator's request "both existing and not yet
existing":

- **Existing matches.** Knowledge spaces whose audience description and tags
  already fit the goal, ranked strong or partial, so the operator can reuse one
  instead of duplicating.
- **A proposed new space.** A name, a URL-safe slug, an end-user-facing audience
  description, and example questions, written in the deployment's organization
  language.
- **Recommended sources.** Catalog feed and crawl presets matched by sector
  (for example Boverket PBL for the building sector), the municipality's Open
  ePlatform e-service portal when the goal names a Swedish municipality, and
  relevant dataset entries (SCB, Kolada, Socialstyrelsen).

The helper completion model produces the proposal. The deployment must have a
default helper model configured (under Models). When none is set, the assistant
reports that instead of guessing.

## The model never drives a mutation

The helper model only proposes. Every id it returns is re-resolved against
source-of-truth before the operator sees it, and again before anything is
created:

- Catalog entry ids that are not in the catalog are dropped.
- The proposed slug is sanitized and de-duplicated against existing collections.
- The municipality name is resolved through the bundled registry to a verified
  portal URL.

Datasets are treated as soft suggestions. The model names a relevant dataset
provider, but it never invents municipality codes or table ids. The operator
fills those parameters in the same per-provider UI the catalog install uses
before a dataset is included.

## Surfaces

The behavior lives in one shared command, called from both surfaces, so the web
UI and an MCP agent can never drift.

- **Web wizard.** A four-step wizard (goal, basics, sources, review) where the
  operator edits the proposal (new space fields, source checkboxes, dataset
  parameters) and creates everything with one button. One instance is mounted in
  the app layout behind a small context, so it opens from anywhere: the command
  palette (the "Describe a goal" action), the topbar launcher, an always-present
  dashboard call to action (a hero prompt on an empty deployment, a compact
  button on an active one), and a caret attached to the primary create button on
  the Collections and Access (api-keys) pages. This split button keeps the plain
  create action one click away and opens the funnel from the caret. It can also
  be launched from a grant's detail page (Access tab), which preselects that
  grant as the destination so the operator builds a space _for_ it. All of these
  are available at any deployment age, not only on first run. They render only
  when a helper model is configured and the operator can create collections.
- **Management MCP.** Two control-plane ops on the
  [management server](./management-mcp.md): `suggest_space_setup` (read-only,
  returns the proposal) and `apply_space_setup` (creates the space and installs
  the chosen sources in one call). The `/build` (`/bygg`) prompt recipe drives
  the flow from chat.

In a strict-mode admin chat, prefer applying through the granular
`create_collection` and `install_catalog_source` ops so each mutation elicits
its own confirmation. `apply_space_setup` is the one-shot path used by the web
button and non-strict chats.

## Make it searchable (the last mile)

Creating the space is only half the journey. After apply, the wizard transitions
into its terminal step, "Make it searchable". The step opens with a compact
chain strip (space created, sources indexing, no access yet) and three
explicit choices, so leaving without a grant is a stated decision rather
than a silent exit:

- **Connect a chat** (preselected). Continues to a provisioning screen with two
  destinations:
  - **Create and provision a new grant.** Mint a grant scoped to the assembled
    spaces and provision it to an OpenWebUI model or an Eneo space (+ optional
    assistant) through the integration-aware target picker. The operator never
    handles a bearer token.
  - **Add to an existing grant.** Widen a grant that is already wired to its
    client so it also reaches the new space. This unions the new collection ids
    into the grant's ceiling (a no-op when the grant is unrestricted, since it
    already reaches every collection) with no new credential and no
    re-provisioning. Preselected and locked when the funnel was launched from
    that grant's detail page (that launch skips the choice screen). The picker
    lists the deployment's active MCP-surface grants.
- **Use the MCP endpoint directly.** For Claude, Cursor, or custom agents. Mints
  a headless grant scoped to the assembled spaces and lands on the grant's
  detail page, which shows the endpoint URL and the one-time bearer.
- **Not now.** Exits to the overview. Nothing is persisted for this choice: the
  overview's chain strip derives the missing grant from data and keeps
  showing the incomplete link until the space is searchable in a tool.

When the deployment has neither an attachable grant nor a configured
integration, the chat choice is disabled and links to Integrations to connect a
chat tool first. Below the choices, a live indexing-status panel shows the
freshly-installed sources filling in as they fetch in the background.

Adding to a grant is additive: `add_api_key_collections` unions the new
collections into the grant's ceiling, so attaching a second space never removes
the reach of the first.

## Starter examples

Step 1 of the wizard offers a row of clickable example chips that prefill the
goal field. They guide operators who are unsure how to phrase a goal. Each chip
has a label (the short text) and a value (the fuller goal sentence inserted on
click).

The defaults ship per locale in code (`src/lib/goal-settings/defaults.ts`),
since they are end-user-facing helper content, not operator chrome. An operator
can replace them for the deployment on the Settings page (`/settings`). The
override is a single wholesale-replace setting: a stored list takes over, an empty
list hides the row, and resetting falls back to the coded defaults for the
operator's language. The goal funnel reads the effective list in the app layout,
so a change is picked up on the next navigation.

The management server exposes the same setting as `get_goal_examples` and
`update_goal_examples`, so an MCP agent can read or replace the examples the same
way the Settings editor does.

## Audit

The assistant adds no audit action of its own. Applying a proposal runs the
existing commands, so each created resource carries its own row:
`admin.collection.create` for the new space and `admin.crawl_source.create` or
`admin.data_source.create` for each installed source. The terminal step audits
under its destination's own command: `admin.api_key.add_collections` when
attaching to an existing grant, `admin.api_key.create` +
`admin.api_key.provision_target` when creating and provisioning a new one, or
`admin.api_key.create` alone for the direct-MCP path. Editing the starter examples audits
under `admin.goal_example_setting.update`.

Source: `src/lib/commands/space-setup.ts`,
`src/lib/commands/goal-settings.ts`, `src/lib/goal-settings/**`,
`src/app/[locale]/(app)/settings/page.tsx`,
`src/app/[locale]/(app)/settings/_components/goal-examples-editor.tsx`,
`src/lib/commands/integrations.ts` (`resolveReachTargets`),
`src/lib/commands/api-keys.ts` (`addApiKeyCollectionsCommand`),
`src/app/actions/api-keys.ts` (`addApiKeyCollectionsAction`,
`listAttachableGrantsAction`), `src/lib/schemas/space-setup.ts`,
`src/app/[locale]/(app)/collections/space-setup-wizard.tsx`,
`src/app/[locale]/(app)/_components/goal-funnel/**` (incl.
`goal-funnel-split-button.tsx`),
`src/lib/mcp/tools/management/registry.ts` (`suggest_space_setup`,
`apply_space_setup`, `add_api_key_collections`).
