# Space-setup assistant (build a kunskapsyta from a goal)

A goal-first way to set up a knowledge space. The operator describes a purpose
in plain language, for example "an assistant that answers Sundsvall residents'
questions about building permits", and Ladan returns existing knowledge spaces
that already match plus a proposed new one with a recommended source set. The
operator reviews the proposal and applies it in one step.

This is orchestration over existing primitives. It creates nothing new in the
data model. It composes the collection-create flow and the
[source catalog](./source-catalog.md) install command.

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

- **Web wizard.** The "New knowledge space" button on the Collections page (and
  the dashboard) is a dropdown with two ways to start: "From a goal" and "Blank
  knowledge space". "From a goal" opens a four-step wizard (goal, basics,
  sources, review) where the operator edits the proposal (new space fields,
  source checkboxes, dataset parameters) and creates everything with one button.
  The goal item is disabled when no helper model is configured.
- **Management MCP.** Two control-plane ops on the
  [management server](./management-mcp.md): `suggest_space_setup` (read-only,
  returns the proposal) and `apply_space_setup` (creates the space and installs
  the chosen sources in one call). The `/build` (`/bygg`) prompt recipe drives
  the flow from chat.

In a strict-mode admin chat, prefer applying through the granular
`create_collection` and `install_catalog_source` ops so each mutation elicits
its own confirmation. `apply_space_setup` is the one-shot path used by the web
button and non-strict chats.

## Audit

The assistant adds no audit action of its own. Applying a proposal runs the
existing commands, so each created resource carries its own row:
`admin.collection.create` for the new space and `admin.crawl_source.create` or
`admin.data_source.create` for each installed source.

Source: `src/lib/commands/space-setup.ts`,
`src/lib/schemas/space-setup.ts`,
`src/app/[locale]/(app)/collections/space-setup-wizard.tsx`,
`src/lib/mcp/tools/management/registry.ts` (`suggest_space_setup`,
`apply_space_setup`).
