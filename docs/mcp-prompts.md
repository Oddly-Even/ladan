# Prompt recipes (one catalog, every integration)

Ladan ships a single **vendor-neutral recipe catalog** that surfaces curated prompts to
end users through whichever integration the org runs:

- **Eneo / native MCP clients**: as the MCP **`prompts`** primitive (`prompts/list`,
  `prompts/get`), a slash-command menu / prompt picker the model expands.
- **OpenWebUI**: as slash-command **presets** provisioned into the instance over its admin
  API (OpenWebUI consumes Ladan over the OpenAPI tool-server path, which carries no MCP
  prompts, so the recipes are pushed as presets instead).

Because both come from one catalog, an org that switches between Eneo and OpenWebUI (or
runs both) sees the **same recipes**. Editing a recipe once updates both.

`Source: src/lib/recipes/** (catalog + resolution + MCP projection), src/lib/openwebui/recipe-projection.ts (OpenWebUI projection), src/lib/recipes/store.ts (overlay store).`

## The recipe model

A recipe is a named instruction template with `{{var}}` placeholders and an ANY-OF
tool-gate:

```ts
{ id, command, title, body /* with {{var}} */, requiresTools: string[] }
```

- **`{{var}}` placeholders are the parameters.** The MCP projection derives a structured
  prompt argument per placeholder and substitutes it server-side. The OpenWebUI projection
  leaves the literal `{{var}}` for OpenWebUI's own prompt-variable UI. One authoring model,
  two transports (`src/lib/recipes/args.ts`).
- **`requiresTools` gates the recipe** (any-of, `[]` = always). A recipe is offered only
  when the integration's grant exposes a backing tool, so `/eservices` never appears
  without an e-service collection, and a grant scoped away from a capability never sees the
  recipes that need it. MCP gates per-grant at server build. OpenWebUI gates by the
  pairing's callback-key tools (the manual `provision_knowledge_prompts` op gates
  deployment-wide).
- **`id`** is the MCP prompt name and the OpenWebUI reconciliation key. The command derives
  it, so operators only manage the command.

The default catalog is bilingual (sv/en). MCP renders in the request locale (falling back
to `MCP_DEFAULT_LOCALE`), OpenWebUI in the org's language. Recipe copy is content (shown to
the org's chat users), not operator chrome, so it lives in code per locale, like the rest
of `openwebui/defaults.ts`.

## Default recipes

| Recipe            | Offered when the grant exposes…                | Placeholder    |
| ----------------- | ---------------------------------------------- | -------------- |
| `discover`        | `describe_scope` (always on knowledge grants)  | —              |
| `plan_space`      | `management_op` (management grants only)       | `{{goal}}`     |
| `fix_gaps`        | `management_op` (management grants only)       | —              |
| `overview`        | `overview`                                     | `{{topic}}`    |
| `research`        | `deep_research` / `deep_retrieve` / `overview` | `{{question}}` |
| `grounded_answer` | `search_knowledge`                             | `{{question}}` |
| `factcheck`       | `search_knowledge`                             | `{{claim}}`    |
| `eservices`       | `search_eservices`                             | `{{need}}`     |
| `whats_new`       | `list_recent_changes` / `search_feeds`         | `{{topic}}`    |

## Editing recipes

Operators edit the catalog on the **`/prompts`** page (a vendor-neutral surface, not under
either integration). A single Customize toggle: off shows the coded defaults and resets to
them, on lets you edit the set. Each recipe has a command, title, body, and a tool-gate
multiselect. The same edits are also available over the management MCP (`get_recipes` /
`update_recipes`). Edits are stored once (the `recipe` table) and read by both projectors.
That is the unification.

### How the store resolves

The `recipe` table is an **overlay** on the coded catalog, one row per recipe keyed on the
stable id derived from the command. Resolution is a merge, not a replace:

| Row                                                | Effect                                               |
| -------------------------------------------------- | ---------------------------------------------------- |
| id matches a coded default                         | overrides that default **in place** (keeps its slot) |
| id is unknown                                      | appends, ordered by `position`                       |
| tombstone (`deleted_at` set, content columns null) | suppresses the coded default                         |
| no row                                             | the coded default resolves as-is                     |

An empty table means pure coded defaults. Saving from `/prompts` submits the whole effective
list, so every recipe gets an explicit `position` and each coded default the operator dropped
becomes a tombstone.

The overlay grain is what lets ownership sit on a single recipe: a distributable bundle can
own one recipe, notice that the operator edited **that** recipe, and offer adopt-or-keep on
it. A consequence worth knowing: a coded default added in a later release now appears on a
deployment that has customized its catalog. The retired wholesale array suppressed upstream
additions forever.

The OpenWebUI integration page (`/integrations/openwebui/content`) keeps only its genuinely
OpenWebUI-specific chrome (the default model name + system prompt and starter chips that seed a
grant-provisioned model, plus the banner).

## Adding a default recipe

Add a `Recipe` to `RECIPE_DEFAULTS` in `src/lib/recipes/catalog.ts` (bilingual title /
command / body, plus `requiresTools`). Both projectors pick it up, with no per-integration
wiring. If it gates on a tool kind not yet listed, add it to `RECIPE_GATE_TOOL_KINDS` so the
editor offers it.

## Relationship to the steering prompt

The per-grant [steering prompt](consuming-servers.md) is the always-on instruction injected
into the MCP `instructions` field ("USE the tools, cite, answer in the user's language").
Recipes are the complement: invokable, named tasks the user picks on demand. Both are
derived from the grant's effective tools, so they stay consistent.
