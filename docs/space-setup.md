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
  button on an active one), and the "From a goal" item in the Collections page
  "New knowledge space" dropdown. All of these are available at any deployment
  age, not only on first run. They render only when a helper model is configured
  and the operator can create collections.
- **Management MCP.** Two control-plane ops on the
  [management server](./management-mcp.md): `suggest_space_setup` (read-only,
  returns the proposal) and `apply_space_setup` (creates the space and installs
  the chosen sources in one call). The `/build` (`/bygg`) prompt recipe drives
  the flow from chat.

In a strict-mode admin chat, prefer applying through the granular
`create_collection` and `install_catalog_source` ops so each mutation elicits
its own confirmation. `apply_space_setup` is the one-shot path used by the web
button and non-strict chats.

## Reach and test (the last mile)

Creating the space is only half the journey. After apply, the wizard stays open
and transitions into a success phase with two parts:

- **Reach.** One card per integration the deployment has actually configured. An
  OpenWebUI-only org sees only OpenWebUI, an Eneo-only org sees only Eneo, an org
  with both sees both, and an org with neither gets a plain-language handoff to
  Integrations to connect a chat tool first. One click adds the new space's
  paired knowledge endpoint to that connection. The operator never handles a
  bearer token. The restricted callback key is minted and scoped silently by the
  underlying pairing.
- **Test.** An embedded playground chat scoped to the new space's paired
  endpoint, so the operator asks a question and watches a grounded answer come
  back from the new corpus before leaving the wizard.

The expose action is additive, never a replace. Each `pairConnection` treats its
exposed set as the full desired state and re-derives the callback key's
collection ceiling from it, so the command unions the new endpoint with whatever
the connection already exposes. Exposing a second space therefore never
un-exposes the first.

Two control-plane ops mirror the web actions, one per integration (the two
integrations are bespoke parallel modules, so the commands are parallel too):
`expose_collection_to_openwebui` and `expose_collection_to_eneo`, each taking
`{ collectionSlug, connectionId }`.

## Audit

The assistant adds no audit action of its own. Applying a proposal runs the
existing commands, so each created resource carries its own row:
`admin.collection.create` for the new space and `admin.crawl_source.create` or
`admin.data_source.create` for each installed source. Exposing the space audits
under the integration's existing pairing action
(`admin.openwebui_connection.pair` or `admin.eneo_connection.pair`) with an
`expose-collection` subtype.

Source: `src/lib/commands/space-setup.ts`,
`src/lib/commands/integrations.ts` (`resolveReachTargets`,
`resolveCollectionPairedEndpointId`),
`src/lib/commands/openwebui.ts` + `src/lib/commands/eneo.ts`
(`exposeCollectionTo*Command`), `src/lib/schemas/space-setup.ts`,
`src/lib/schemas/integrations.ts`,
`src/app/[locale]/(app)/collections/space-setup-wizard.tsx`,
`src/app/[locale]/(app)/_components/goal-funnel/**`,
`src/lib/mcp/tools/management/registry.ts` (`suggest_space_setup`,
`apply_space_setup`, `expose_collection_to_openwebui`,
`expose_collection_to_eneo`).
