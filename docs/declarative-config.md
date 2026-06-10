# Declarative configuration (plan / apply)

Describe operator configuration (provider credentials, models, collections,
crawl/feed sources, MCP servers, API keys) as a single declarative document and
reconcile it into the deployment, Terraform-style. `plan` shows the delta,
`apply` converges to it. The same engine backs every surface (management MCP
tool, CLI, deploy step), and `export` produces a spec from live state, so import
and export are symmetric.

Source: `src/lib/config-engine/**`. It sits **on top of** the command layer
(`src/lib/commands/**`). Every write flows through the same commands the web UI
and management MCP use, so RBAC (`authz.require`) and audit (`withAudit`) are
preserved. It is not a second way to mutate the DB. It is a desired-state driver
over the existing one.

**Prefer this over the imperative per-resource tools for structural or
multi-resource changes**: changing a server's auth mode, connecting a server to
collections, or editing several resources at once.
`export → edit → apply` reconciles the whole set in one pass. The per-resource
`create_*`/`update_*` tools are best for a single targeted edit, and some changes
(connecting collections) aren't expressible through them at all.

## The spec

A `LadanConfigSpec` (zod-validated, `src/lib/config-engine/spec.ts`) is one
`version: 1` document with an array per resource type. Resources reference each
other by **natural key**, never by DB uuid, so a spec is portable across
deployments:

| Resource                                                                        | Natural key                                       |
| ------------------------------------------------------------------------------- | ------------------------------------------------- |
| `providerCredentials`                                                           | `{kind, label}`                                   |
| `embeddingModels` / `completionModels` / `rerankModels` / `transcriptionModels` | `{provider:{kind,label}, modelName}`              |
| `collections`                                                                   | `slug`                                            |
| `crawlSources`                                                                  | `url` (carries `collections: slug[]` membership)  |
| `mcpServers`                                                                    | `slug` (template-backed only, `kind: "template"`) |
| `apiKeys`                                                                       | `name`                                            |

The spec is structural. The commands enforce deep rules (pricing consistency,
immutability, "one default per model family") at apply time, rather than
duplicating them in the schema.

**MCP server reconfiguration.** An `mcpServers` entry is a template-backed
endpoint: `{ kind: "template", slug, name, templateId, parameterValues,
toolOverrides?, auth? }`. Universal endpoints are auto-provisioned infra (one
per embedding model) and are not spec resources: plan ignores them and export
omits them. Apply updates a template server's `parameterValues` (e.g. the
collections a knowledge server searches), `auth` mode, and `templateId` (e.g.
`knowledge` → `open-eplatform`) **in place**, so the row keeps its id.

A minimal example (`config/specs/example.json`):

```json
{
  "version": 1,
  "providerCredentials": [
    { "kind": "openai", "label": "main", "apiKeyRef": { "from": "env", "var": "OPENAI_API_KEY" } }
  ],
  "embeddingModels": [
    {
      "provider": { "kind": "openai", "label": "main" },
      "name": "small",
      "modelName": "text-embedding-3-small",
      "dim": 1536,
      "default": true
    }
  ],
  "collections": [{ "slug": "docs", "name": "Docs", "embeddingModel": "default" }],
  "mcpServers": [
    {
      "kind": "template",
      "slug": "docs-kb",
      "name": "Docs knowledge",
      "templateId": "knowledge",
      "parameterValues": { "collections": ["docs"] }
    }
  ]
}
```

## plan / apply / prune

- **`plan`** computes per-resource `create | update | delete | no-op` by pairing
  `specKey(s) === actualKey(a)`. It writes nothing. `errors` (immutable-field
  changes, unresolved refs, ambiguous keys) must be empty before an apply.
- **`apply`** executes the plan: create + update in dependency order
  (credentials, then models, collections, crawl sources, MCP servers, API keys),
  a default-flip pass for the model "one default" singletons, then deletes in
  reverse order. Re-applying the same spec is a **no-op** (idempotent). There is
  no outer transaction. Apply is fail-fast and convergent on re-run.
- **prune** (full sync) is opt-in per type via `managed.prune: [...]`. Types not
  listed are additive (rows absent from the spec are left alone). Pruning a type
  deletes its rows that the spec omits. `apply` refuses unless prune is confirmed
  (`--prune` on the CLI, `prune: true` on the MCP tool). `managed.protectExternallyManaged`
  (default true) shields upstream-provisioned rows from prune and update.

## Secrets

A spec never contains a secret value. Secret-bearing fields carry a `SecretRef`
(`{from:"env",var}` | `{from:"file",path}` | `{from:"literal",value}`) the engine
resolves to plaintext **only at apply time**:

- provider credential API key (`apiKeyRef`), crawl basic-auth (`httpAuth.passwordRef`).
- API-key tokens are **generated** on create. The one-time cleartext is returned
  in the apply result's `newSecrets` (store it then, since it is not retrievable
  later).

Provider credential keys are the one secret apply **rotates**: when `apiKeyRef`
resolves to a different key than the stored one (compared by last-4 preview, so
a rotation to a key sharing the last 4 chars is not detected), the plan shows an
in-place `update` and apply re-encrypts the new key. All other secrets are
create-only: re-applying a spec leaves existing token hashes and ciphertext
byte-identical. Export emits placeholder refs/previews, never values, so
`export → apply` is a no-op even for secret-bearing rows.

## Modules (templates as Terraform modules)

`modules: [{ use: <templateId>, name: <slug>, with: {...} }]` instantiate an MCP
template and expand (before plan/apply) into concrete resources:

- a `parameter_form` template (`knowledge`, `grounding`, …) expands into one
  template MCP server whose `parameterValues` are the `with` inputs.
- a `collection_source` template (`open-eplatform`, `feeds`) expands into a
  dedicated collection + a crawl source (the setup's `requiredCrawlType` +
  defaults) + the template MCP server bound to it. This is the declarative form
  of the "new from template" wizard (`src/lib/mcp/template-setup.ts`).

Expansion is a pure function of the inputs. Export is **flat**: it emits concrete
resources, not `modules[]`, so a module-authored spec round-trips behaviorally
(same resources) but not as module calls.

## Surfaces

- **Management MCP**: `plan_config`, `apply_config` (destructive, with prune
  gated by the elicitation confirm), `export_config`. See `docs/management-mcp.md`.
- **CLI**: `bun run config:plan <file>`, `bun run config:apply <file> [--dry-run] [--prune]`,
  `bun run config:export`. Specs are JSON. Sample specs live in `config/specs/`.
- **Deploy step**: run the CLI as a pipeline step after `bun run db:migrate`,
  e.g. `bun run config:apply config/specs/prod.json` (add `--prune` to fully sync).
  This is the GitOps path: commit the spec, apply it on deploy.

## Limitations

- Provider credential `kind` and `label` form the natural key, so changing
  either pairs as delete + create. `baseUrl` and the API key update in place.
- Model `modelName` / `dim` / provider are immutable. Changing them is a plan
  error (register a new model and migrate).
- `api_key.name` is not DB-unique. Two live keys with one name are flagged
  ambiguous, and you must resolve that before apply.
- An `apiKeys` entry is `{ name, surfaces?, capabilities?, collections?,
origin?, group?, tags? }`. `surfaces` defaults to `["mcp", "rest"]` (the
  operator surfaces `mcp` / `rest` / `provisioning`, never `chat`).
  `capabilities` is the capability-bundle ceiling (omitted ⇒ all retrieval
  bundles, never the explicit-only `management` / `openwebui_admin`), and
  `collections` lists collection slugs forming the collection ceiling (omitted
  ⇒ all). `origin` defaults to `config` for declaratively-provisioned keys,
  `group` is the collapsible bucket, and `tags` are filter facets. Origin,
  group, and tags are set on create (not reconciled on update). `Source:`
  [`src/lib/config-engine/spec.ts`](../src/lib/config-engine/spec.ts).
- Export does not reconstruct `modules[]` (flat only).
